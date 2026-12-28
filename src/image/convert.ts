import { App, TFile } from 'obsidian';
import { MANAGED_IMAGE_EXTENSIONS } from './constants';
import { vaultPathFor } from './naming';
import { isAnimatedWebp, isOptimizedFor, optimizationStamp, writeOptimizationMarker } from './optimize-mark';
import { DEFAULT_PNGQUANT_QUALITY, runPngquant } from './pngquant';
import type { PngquantRunner, PngquantSettings } from './pngquant';

/**
 * 图片格式转换（**自带编码器**，不依赖任何别的插件）。
 *
 * ## 自己写的原因
 *
 * 以前这一层是借 Image Converter 的转码器（`imageProcessor.processImage`）：
 * 解码、缩放、编码都由它做。但它那边的粘贴处理是**并发**执行的（`handlePaste` 里
 * `files.map(async …)`，一批图各算各的输出名，同一秒算出来的名字重复），
 * 2026-09 用户实测"粘两张图只剩第一张 / `File already exists`"；它的转码器也经不起
 * 两次调用叠在一起。与其隔着插件边界求它别并发，不如自己来：
 *
 * - **编码用浏览器自带的 canvas**（`canvas.toBlob('image/webp', quality)`）——
 *   这正是它转 webp/jpg/png 用的东西，几十行就够，没有额外依赖、没有许可证问题；
 * - **一次一张、名字不重复**：调用方（`transfer.ts` 的导入、「粘贴图片」、两条转换命令、
 *   「整理图片」）本来就一张一张 `await`，这里不需要额外的队列。
 *
 * 它真正比我们多出来的能力（AVIF 走 ffmpeg、pngquant、HEIC/TIFF 解码、非破坏性缩放）
 * 我们不做：解不了的格式按原样留着，用户要那些就继续用 Image Converter 自己。
 *
 * ## 幂等与代际失真
 *
 * 此前判断"优化过没有"只看扩展名（是不是目标格式）：目标格式是 WebP 时，本来就是 webp 的
 * 图片（例如粘贴进来的）会被直接跳过，大小没有优化；目标格式是 PNG（pngquant）时扩展名
 * 始终是 `.png`，每次整理都会把同一张 PNG 再压一遍，造成逐代失真。2026-12 改为把优化计划
 * 写进图片元数据（见 `image/optimize-mark.ts`）：相同计划再次遇到同一张图时读到一致标记
 * 就跳过，只有设置变化（格式或质量不同）才重新处理。
 *
 * ## 三条规则
 *
 * 1. **`.gif` 与动画 WebP 不转换**：canvas 只绘制第一帧，动图会变成静图且无法恢复；
 * 2. **已按同一计划优化过的图片不再压缩**：格式转换后文件名带新扩展名，同格式重压靠标记跳过；
 * 3. **格式转换采用编码结果（即使比原来大）；同格式重压只采用收益达到
 *    `SAME_FORMAT_MIN_SAVING` 的结果**。收益门槛来自实测：2026-12 用 Pillow 对同一张
 *    800×600 截图重复压缩，WebP 质量 75 同质量重压每代只小 0.5%–1%，pngquant 二次压缩
 *    只小 6.6%；质量 95 的 WebP 压到 75 省 36%，PNG 首次 pngquant 省 91%。门槛取 10%，
 *    已压过的图片达不到门槛而跳过，只压有压缩空间的图片。
 */

/**
 * 同格式重压的最小收益比例：结果至少比原图小 10% 才采用。
 * 实测依据见文件头；格式转换不受此门槛限制（目标格式统一优先）。
 */
export const SAME_FORMAT_MIN_SAVING = 0.1;

/**
 * 我们能编出来的目标格式：canvas 的三种 + **PNG（pngquant）**。
 *
 * `PNGQUANT` 的输出也是 `.png`，只是压缩交给用户自己装的 pngquant（见 `pngquant.ts`）——
 * 它是有损调色板量化，专门用来把 PNG 压小。
 */
export type ConvertFormat = 'WEBP' | 'JPEG' | 'PNG' | 'PNGQUANT';

/** 一次转换要用的参数：目标格式 + 质量 */
export interface ConvertPlan {
	format: ConvertFormat;
	/** 0–100（canvas 的 `toBlob` 要 0–1，调用前除以 100）；PNGQUANT 不用它 */
	quality: number;
	/** 目标格式是 `PNGQUANT` 时才有：可执行文件路径 + 质量档（`65-80`） */
	pngquant?: PngquantSettings;
}

/** 编码器：把字节转成目标格式。默认实现用 canvas，测试里换成替身 */
export type EncodeImage = (request: EncodeRequest) => Promise<ArrayBuffer | null>;

/** 交给编码器的东西 */
export interface EncodeRequest {
	bytes: ArrayBuffer;
	/** 源 MIME（照扩展名给；解码器自己会按魔数再判断一次） */
	sourceMime: string;
	/** 目标 MIME */
	targetMime: string;
	/** 0–100 */
	quality: number;
}

/** 目标格式 → MIME */
const MIME_FOR_FORMAT: Record<ConvertFormat, string> = {
	WEBP: 'image/webp',
	JPEG: 'image/jpeg',
	PNG: 'image/png',
	// pngquant 这个处理路径不走 canvas；这一项只是让类型完整（真执行时不会读到它）
	PNGQUANT: 'image/png',
};

/** 目标格式 → 扩展名；`null` 表示这个格式我们不接（pngquant 的输出也是 `.png`） */
export function targetExtension(format: string): string | null {
	switch (format) {
		case 'WEBP': return 'webp';
		case 'JPEG': return 'jpg';
		case 'PNG':
		case 'PNGQUANT': return 'png';
		default: return null;
	}
}

/**
 * 设置里的「目标格式」+「转换质量」（+ pngquant 那两项）→ 转换计划；识别不出来时 `null`
 * （= 这一步不做）。
 *
 * 手改过 data.json、老版本留下的 `preset` / `avif` 都在这里被挡下 —— 宁可什么都不转，
 * 也不猜一个格式下手。四个调用方（导入 / 粘贴 / 两条命令 / 整理图片）共用这一份收敛。
 *
 * `pngquant` 这一档**路径可以留空**：留空＝用系统里装的那份内容（`PATH` 里的 `pngquant`，
 * 或几个常见安装位置，见 `pngquantCandidates`）。真执行之前由调用方先探一次
 * （`probePngquant`），没探到就整步不做并提示用户 —— 这里不拦，免得"设置里空着、
 * 但系统里明明装了"这种最常见的用法被挡在门外。
 */
export function convertPlanFrom(
	formatSetting: string,
	qualitySetting: string,
	pngquantPath = '',
	pngquantQuality = DEFAULT_PNGQUANT_QUALITY
): ConvertPlan | null {
	const raw = (formatSetting ?? '').trim().toUpperCase();
	const format: ConvertFormat | null =
		raw === 'WEBP' ? 'WEBP'
			: raw === 'JPG' || raw === 'JPEG' ? 'JPEG'
				: raw === 'PNG' ? 'PNG'
					: raw === 'PNGQUANT' ? 'PNGQUANT'
						: null;
	if (!format) return null;

	const quality = Number((qualitySetting ?? '').trim());
	const plan: ConvertPlan = {
		format,
		quality: Number.isFinite(quality) ? Math.min(100, Math.max(1, Math.round(quality))) : 75,
	};
	if (format === 'PNGQUANT') {
		plan.pngquant = {
			// 留空是合法的：真执行时 `runPngquant` 去系统里找（探测结果优先，其次裸命令名交给 PATH）
			path: (pngquantPath ?? '').trim(),
			quality: (pngquantQuality ?? '').trim() === '' ? DEFAULT_PNGQUANT_QUALITY : pngquantQuality.trim(),
		};
	}
	return plan;
}

/** 格式的小写标签（提示文案里用：`WEBP` → `webp`） */
export function formatLabel(format: string): string {
	return targetExtension(format) ?? format;
}

/** 文件名的小写扩展名（没有点号时为空串） */
function extensionOf(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.substring(dot + 1).toLowerCase() : '';
}

/** 扩展名 → MIME */
function mimeForExtension(ext: string): string {
	switch (ext.toLowerCase()) {
		case 'png': return 'image/png';
		case 'jpg':
		case 'jpeg': return 'image/jpeg';
		case 'gif': return 'image/gif';
		case 'bmp': return 'image/bmp';
		case 'webp': return 'image/webp';
		case 'avif': return 'image/avif';
		case 'heic':
		case 'heif': return 'image/heic';
		case 'tif':
		case 'tiff': return 'image/tiff';
		default: return 'application/octet-stream';
	}
}

/** 同名的目标格式文件名（`a.png` → `a.webp`）；没有扩展名映射时返回 `null` */
export function convertedFileName(name: string, format: string): string | null {
	const ext = targetExtension(format);
	if (!ext) return null;
	const dot = name.lastIndexOf('.');
	const stem = dot > 0 ? name.substring(0, dot) : name;
	if (!stem) return null;
	return `${stem}.${ext}`;
}

/**
 * 这张图在扩展名层面该不该处理（纯判定，不读文件内容）。
 *
 * - **已经是目标格式的**：WebP / JPEG 仍可能做一次同格式压缩（真正压过没有由标记判断，
 *   见 `selectPendingImages` 与 `convertImageBytes`）；PNG 目标不重编码；PNGQUANT 专压 PNG；
 * - **`.gif` 一律不转**（动图会被拍成一张静图，不可逆）；动画 WebP 在读到字节后再挡；
 * - 没有扩展名 / 不在受管位图清单里的不转（svg 这类矢量图当文本处理更合适）。
 *
 * `PNGQUANT` **只接 PNG 源** —— pngquant 只支持 PNG，喂别的格式进去只会报错退出
 * （Image Converter 那边也是这样：非 PNG 源走进 pngquant 就失败，退回原图）。
 */
export function shouldConvertFile(name: string, plan: ConvertPlan | null): boolean {
	if (!plan) return false;
	const ext = targetExtension(plan.format);
	if (!ext) return false;
	const current = extensionOf(name);
	if (current === '') return false;
	if (current === 'gif') return false;
	if (!(MANAGED_IMAGE_EXTENSIONS as readonly string[]).includes(current)) return false;
	if (plan.format === 'PNGQUANT') return current === 'png';
	if (current === ext) return plan.format === 'WEBP' || plan.format === 'JPEG';
	return true;
}

/**
 * 这张图最终会是什么扩展名（不带点）：会换扩展名就是目标格式那个，不换时 `null`。
 *
 * 用途只有一个 —— 起名字**之前**先问一句（`transfer.ts` 的导入循环）：写入磁盘的是
 * 目标格式那个文件，命名就得按最终扩展名来。按源扩展名生成会出这种事：同一秒里的
 * png 与 jpg 只差扩展名，两个名字各自"没被占"，可两张最终都叫 `xxx.webp`
 * （2026-09 用户报告的"粘贴多张图只有第一张转了 webp"）。
 *
 * 同格式优化不换扩展名，返回 `null`，命名沿用原扩展名。
 */
export function plannedExtension(fileName: string, plan: ConvertPlan | null): string | null {
	if (!plan || !shouldConvertFile(fileName, plan)) return null;
	const target = targetExtension(plan.format);
	if (!target || extensionOf(fileName) === target) return null;
	return target;
}

/** 全库扫描用：这批文件里哪些该转换或尝试优化（纯判定，便于测试） */
export function selectConvertibleImages<T extends { name: string; extension: string }>(
	files: T[],
	plan: ConvertPlan
): T[] {
	const managed = new Set<string>(MANAGED_IMAGE_EXTENSIONS);
	return files.filter(file => managed.has(file.extension.toLowerCase()) && shouldConvertFile(file.name, plan));
}

/**
 * 在扩展名候选里再排除已按当前计划优化过、以及动画 WebP 的文件。
 *
 * 需要读字节判断的两类：同格式优化（WebP / JPEG）与 PNGQUANT（PNG 同名重压）——
 * 读标记、看是否带动画块；其余格式转换的候选不读字节，留给 `convertImageBytes` 处理。
 */
export async function selectPendingImages<T extends { name: string; extension: string; path: string }>(
	app: App,
	files: T[],
	plan: ConvertPlan | null
): Promise<T[]> {
	if (!plan) return [];
	const target = targetExtension(plan.format);
	if (!target) return [];
	const pending: T[] = [];
	for (const file of selectConvertibleImages(files, plan)) {
		const current = extensionOf(file.name);
		const needsBytes = plan.format === 'PNGQUANT' || current === target || current === 'webp';
		if (!needsBytes) {
			pending.push(file);
			continue;
		}
		const vaultFile = app.vault.getAbstractFileByPath(file.path);
		if (!(vaultFile instanceof TFile)) {
			pending.push(file);
			continue;
		}
		try {
			const bytes = await app.vault.readBinary(vaultFile);
			if (isAnimatedWebp(bytes)) continue;
			if ((plan.format === 'PNGQUANT' || current === target) && isOptimizedFor(bytes, plan)) continue;
			pending.push(file);
		} catch (err) {
			// 读取失败时保留在清单里：执行阶段按失败计数并记日志
			console.error(`⚠️ 读取图片失败，保留在待处理清单里：${file.path}`, err);
			pending.push(file);
		}
	}
	return pending;
}

/** 编码结果是不是真的那个格式（按魔数判断，别信编码器说了什么） */
export function looksLikeFormat(bytes: ArrayBuffer, format: string): boolean {
	const head = new Uint8Array(bytes.slice(0, 16));
	if (head.length < 12) return false;
	const ascii = (from: number, to: number): string =>
		Array.from(head.slice(from, to)).map(code => String.fromCharCode(code)).join('');

	switch (format) {
		case 'WEBP':
			return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
		case 'PNG':
			return head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
		case 'JPEG':
			return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
		default:
			return false;
	}
}

/** 解码出来的图：能画进 canvas 的东西 + 它的尺寸 + 怎么释放 */
interface DecodedImage {
	draw: CanvasImageSource;
	width: number;
	height: number;
	close: () => void;
}

/**
 * 把图片字节解码成能画进 canvas 的东西。
 *
 * 优先 `createImageBitmap`：它带 `imageOrientation: 'from-image'`，手机拍的 JPEG 不会躺倒。
 * 它解不了的（HEIC/TIFF 这类 Chromium 原生不支持的）退回 `<img>` 试一次，再不行返回 `null`
 * —— 调用方按"没转成"处理，图片保持原格式，一个字都不会丢。
 */
async function decodeImage(blob: Blob): Promise<DecodedImage | null> {
	try {
		const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
		return { draw: bitmap, width: bitmap.width, height: bitmap.height, close: () => { bitmap.close(); } };
	} catch {
		// 换个解码器再试（<img>）
	}

	const url = URL.createObjectURL(blob);
	try {
		const element = await new Promise<HTMLImageElement>((resolve, reject) => {
			const img = new Image();
			img.onload = () => { resolve(img); };
			img.onerror = () => { reject(new Error('图片解不开')); };
			img.src = url;
		});
		return {
			draw: element,
			width: element.naturalWidth,
			height: element.naturalHeight,
			close: () => { URL.revokeObjectURL(url); },
		};
	} catch {
		URL.revokeObjectURL(url);
		return null;
	}
}

/**
 * 默认编码器：**浏览器自带的 canvas**。解码 → 画到画布 → 编成目标格式。
 *
 * `.gif` 不在这里把关（`shouldConvertFile` 已经挡了）：canvas 只会画第一帧。
 */
export const encodeWithCanvas: EncodeImage = async (request: EncodeRequest) => {
	const decoded = await decodeImage(new Blob([request.bytes], { type: request.sourceMime }));
	if (!decoded) return null;

	try {
		// `createEl` 是 Obsidian 的全局助手（等价于 `document.createElement`，也是 lint 要求的写法）
		const canvas = createEl('canvas');
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		const context = canvas.getContext('2d');
		if (!context) return null;
		// JPEG 没有透明通道：先填一层白底，免得透明区变成黑块
		if (request.targetMime === MIME_FOR_FORMAT.JPEG) {
			context.fillStyle = '#ffffff';
			context.fillRect(0, 0, canvas.width, canvas.height);
		}
		context.drawImage(decoded.draw, 0, 0);

		const blob = await new Promise<Blob | null>(resolve => {
			canvas.toBlob(resolve, request.targetMime, request.quality / 100);
		});
		if (!blob || blob.size === 0) return null;
		return await blob.arrayBuffer();
	} catch (err) {
		console.error('⚠️ 转换图片时出错，按原格式处理这张图', err);
		return null;
	} finally {
		decoded.close();
	}
};

/**
 * 把**一张还没写入磁盘的图片**转成目标格式的字节与新文件名。
 *
 * "先转换、再写入磁盘"是刻意的：先按原格式写进仓库再转换，中间那一刻会多出一个谁也指不到的
 * png（同步插件可能已经把它传走了），转完还得把它删掉 —— 走内存既没有中转文件，也不需要删除步骤。
 *
 * 同格式重压（WebP → WebP、JPEG → JPEG、pngquant 压 PNG）只采用收益达到
 * `SAME_FORMAT_MIN_SAVING` 的结果；收益不足时保留原图像素、只写入标记，下一次直接跳过。
 * 格式转换（换扩展名）仍采用编码结果，即使比原图大。
 *
 * @param input 原文件名（含扩展名，用来判格式）、原始字节，以及要放到哪个附件夹
 * @param plan `null` = 不转换（调用方没开这一步）
 * @param encode 编码器（默认 canvas；测试里换成替身）
 * @param pngquant 目标格式是 `PNGQUANT` 时用的执行器（默认真执行 pngquant；测试里换成替身）
 * @returns 转换后的文件名 + 字节（`kept: true` 表示保留原图像素、只写入了优化标记）；
 *   没处理（不接的格式 / 动图 / 已优化过 / 重名 / 解不开）时 `null`
 */
export async function convertImageBytes(
	app: App,
	input: { name: string; bytes: ArrayBuffer; folder?: string; selfPath?: string },
	plan: ConvertPlan | null,
	encode: EncodeImage = encodeWithCanvas,
	pngquant: PngquantRunner = runPngquant
): Promise<{ name: string; bytes: ArrayBuffer; kept?: boolean } | null> {
	if (!plan) return null;
	if (!shouldConvertFile(input.name, plan)) return null;
	if (isAnimatedWebp(input.bytes)) return null;
	if (isOptimizedFor(input.bytes, plan)) return null;

	const targetName = convertedFileName(input.name, plan.format);
	if (!targetName) return null;

	const targetPath = vaultPathFor(input.folder ?? '', targetName);
	// 重名就放弃：宁可按原格式留着，也不覆盖仓库里已有的文件。
	// 例外：**要转的就是自身**（pngquant 原地压 PNG，`a.png` → `a.png`）—— 那时目标路径
	// 当然"已经存在"，正是我们要覆盖的那份内容（`optimizeVaultImage` 会把 `selfPath` 传进来）
	if (targetPath !== input.selfPath && app.vault.getAbstractFileByPath(targetPath)) return null;

	const current = extensionOf(input.name);
	// PNGQUANT 这个处理路径不画 canvas：pngquant 直接读取 PNG 字节、吐压缩后的 PNG
	const bytes = plan.format === 'PNGQUANT' && plan.pngquant
		? await pngquant(plan.pngquant, input.bytes)
		: await encode({
			bytes: input.bytes,
			sourceMime: mimeForExtension(current),
			targetMime: MIME_FOR_FORMAT[plan.format],
			quality: plan.quality,
		});
	if (!bytes || bytes.byteLength === 0) return null;
	// 编码器没按要求给（解不开、原样返回了输入）：当没转
	const expected = plan.format === 'PNGQUANT' ? 'PNG' : plan.format;
	if (!looksLikeFormat(bytes, expected)) return null;

	const stamp = optimizationStamp(plan);
	const targetExt = targetExtension(plan.format);
	const sameFormat = targetExt !== null && current === targetExt;
	if (!sameFormat) {
		// 格式转换：比原来大也照用，目标格式统一本身就是目的；能写标记就写上
		return { name: targetName, bytes: writeOptimizationMarker(bytes, stamp) ?? bytes };
	}

	const markedEncoded = writeOptimizationMarker(bytes, stamp);
	if (markedEncoded
		&& markedEncoded.byteLength <= input.bytes.byteLength * (1 - SAME_FORMAT_MIN_SAVING)) {
		return { name: targetName, bytes: markedEncoded };
	}
	// 收益不足：保留原图像素，写入当前计划的标记，避免下次重复压缩
	const markedOriginal = writeOptimizationMarker(input.bytes, stamp);
	if (!markedOriginal) return null;
	return { name: targetName, bytes: markedOriginal, kept: true };
}

/** 单张图片的优化结果：`kept` 表示只写了标记，画面内容未改 */
export interface OptimizeOutcome {
	name: string;
	kept: boolean;
}

/**
 * 优化 / 转换**仓库里已有的一张图片**：改好之后改名（换扩展名）并写回内容。
 *
 * 改名走 Obsidian 自己的 `fileManager.renameFile` —— 它会跟着更新全库链接
 * （wikilink、Markdown 链接、canvas），比我们自己写正则替换可靠。
 * 目标格式与源格式相同（pngquant 压 PNG、同格式重压）时没有改名这一步，直接写回内容。
 *
 * @param pngquant 目标格式是 `PNGQUANT` 时用的执行器（默认真执行 pngquant；测试里换成替身）
 * @returns 优化结果；没处理 / 处理不了时 `null`
 */
export async function optimizeVaultImage(
	app: App,
	file: TFile,
	plan: ConvertPlan | null,
	encode: EncodeImage = encodeWithCanvas,
	pngquant: PngquantRunner = runPngquant
): Promise<OptimizeOutcome | null> {
	if (!plan) return null;

	const converted = await convertImageBytes(
		app,
		{
			name: file.name,
			bytes: await app.vault.readBinary(file),
			folder: file.parent?.path ?? '',
			// 要处理的是自身：pngquant 原地压 PNG、同格式重压时"目标路径已存在"是正常的
			selfPath: file.path,
		},
		plan,
		encode,
		pngquant
	);
	if (!converted) return null;

	const folder = file.parent?.path ?? '';
	const newPath = vaultPathFor(folder, converted.name);
	// 目标格式与源格式相同时没有改名这回事，直接写回内容即可 ——
	// 拿同一个路径去 renameFile 只会得到一次多余的报错
	if (newPath !== file.path) {
		await app.fileManager.renameFile(file, newPath);
	}

	const renamed = app.vault.getAbstractFileByPath(newPath);
	if (!(renamed instanceof TFile)) return null;
	await app.vault.modifyBinary(renamed, converted.bytes);
	return { name: converted.name, kept: converted.kept === true };
}

/**
 * 转换**仓库里已有的一张图片**并返回最终文件名（`optimizeVaultImage` 的兼容入口）。
 *
 * @param pngquant 目标格式是 `PNGQUANT` 时用的执行器（默认真执行 pngquant；测试里换成替身）
 * @returns 转换后的文件名；没转 / 转不动时 `null`
 */
export async function convertVaultImage(
	app: App,
	file: TFile,
	plan: ConvertPlan | null,
	encode: EncodeImage = encodeWithCanvas,
	pngquant: PngquantRunner = runPngquant
): Promise<string | null> {
	const outcome = await optimizeVaultImage(app, file, plan, encode, pngquant);
	return outcome ? outcome.name : null;
}
