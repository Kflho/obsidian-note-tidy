import { App, TFile } from 'obsidian';
import * as fs from 'fs/promises';
import * as path from 'path';
import { getTargetAttachmentFolder } from './attachment-folder';
import type { AttachmentLocationSettings } from './attachment-folder';
import { dataImageRe, externalImageRe } from './constants';
import { convertImageBytes, convertPlanFrom, plannedExtension } from './convert';
import type { ConvertPlan } from './convert';
import { resolvePhysicalPath } from './external-path';
import { buildVaultBasenameMap, formatImageName, generateUniqueTargetPath, vaultPathFor } from './naming';
import type { ImageNamingSettings } from './naming';

/**
 * 外部图片导入（从 main.ts 抽出）。
 *
 * 笔记里的 `![说明](file:///D:/图.png)` 这类链接指向磁盘上的绝对路径：
 * Obsidian 在别的机器 / 别的盘符下读不到它，图片等于丢了。
 * 本段代码把文件**复制**进仓库的附件夹，再把链接换成内部双链 `![[新名字]]`。
 *
 * 另一类是 base64 data URI（`![说明](data:image/webp;base64,…)`）。在编辑器里复制
 * "文字 + 图片"再粘回笔记时，Obsidian 的 HTML 转换只把 png / jpeg 的 data URI 存成附件，
 * webp 等格式原样写进正文，链接目标就是几十 KB 的 base64。两类链接走同一条导入流程。
 */

/** data URI 的 MIME → 扩展名；不在表里的格式保持原样 */
const DATA_IMAGE_EXTENSION: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/jpg': 'jpg',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/bmp': 'bmp',
	'image/avif': 'avif',
	'image/heic': 'heic',
	'image/heif': 'heic',
};

/** 单张 data URI 的解码上限。超过这个大小保持原样，避免一次粘贴长时间占用编辑器。 */
export const MAX_DATA_IMAGE_BYTES = 32 * 1024 * 1024;

/** data URI 的解码结果。`name` 只用于提供扩展名，最终文件名由命名预设生成。 */
export interface DecodedDataImage {
	name: string;
	bytes: ArrayBuffer;
}

/**
 * 把 `data:image/…;base64,…` 解成可导入的字节。
 *
 * 只接受受管位图的 MIME（清单见 `DATA_IMAGE_EXTENSION`）。格式无法识别、内容为空、
 * 或解码后超过 `MAX_DATA_IMAGE_BYTES` 时返回 null，调用方保持原样。
 */
export function decodeDataImage(uri: string): DecodedDataImage | null {
	const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i.exec(uri);
	if (!match) return null;
	const extension = DATA_IMAGE_EXTENSION[match[1]!.toLowerCase()];
	if (!extension) return null;

	// 先按 base64 字符串的长度做上限检查，避免为超大字符串分配内存
	if (match[2]!.length > Math.ceil(MAX_DATA_IMAGE_BYTES / 3) * 4) return null;
	const buffer = Buffer.from(match[2]!, 'base64');
	if (buffer.byteLength === 0 || buffer.byteLength > MAX_DATA_IMAGE_BYTES) return null;

	const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
	return { name: `pasted-image.${extension}`, bytes };
}

/** 导入功能需要的设置项（结构子集，避免依赖 settings/） */
export interface TransferSettings extends AttachmentLocationSettings, ImageNamingSettings {
	/**
	 * 导入的图片同时转成目标格式（`vaultConvertFormat` + `convertQuality`，见 `image/convert.ts`）。
	 * 解不开的格式按原格式导入，不影响图片进库。`undefined` 当作开。
	 */
	convertImportedImages?: boolean;
	vaultConvertFormat: string;
	convertQuality: string;
	pngquantPath: string;
	pngquantQuality: string;
}

/**
 * 把**一张已经在内存里**的图片存进附件夹：起名（按最终扩展名）→ 转格式 → 写入磁盘。
 *
 * 两条路共用：正文里的 `file:///…` 导入（`transferImagesInText`）与「粘贴图片」
 * （`tasks.importPastedImages`）。名字怎么起、要不要转格式、批次里怎么预留，只有这份内容。
 *
 * @param reservedPaths 批次内已预留的完整路径（整库处理时跨笔记共用）
 * @param reservedBasenames 仓库级 basename 注册表（整库处理时跨笔记共用）
 * @returns 写入磁盘的仓库文件（写盘失败直接抛给调用方，那一张跳过、其余照旧）
 */
export async function importImageBytes(
	app: App,
	settings: TransferSettings,
	folder: string,
	source: { name: string; bytes: ArrayBuffer },
	plan: ConvertPlan | null,
	reservedPaths: Map<string, string>,
	reservedBasenames: Map<string, string>
): Promise<TFile> {
	const rawExt = path.extname(source.name);
	// 剪贴板里偶尔把整段 data URL 当名字：扩展名过长或带非法字符时不要它，按无扩展名处理
	const ext = rawExt.length > 10 || /[\\/:*?"<>|\s]/.test(rawExt) ? '' : rawExt;
	const now = window.moment();
	// 这张图最终会是什么格式：**名字按最终扩展名生成**（`generateUniqueTargetPath` 只处理
	// "文件最终会有的名字"，重名时自身会往后推一秒）。按源扩展名生成会出这种事：同一批里的
	// png 与 jpg 在同一秒生成，两个名字各自"没被占"，可两张最终都叫 `xxx.webp`
	// （2026-09 用户报告的"粘贴多张图只有第一张转了 webp"）。
	const planned = plannedExtension(formatImageName(settings.imageNamePreset, ext, now), plan);
	const namingExt = planned ? `.${planned}` : ext;
	const { newFileName, targetVaultPath } = await generateUniqueTargetPath(
		app, settings.imageNamePreset, folder, namingExt, now, reservedPaths, reservedBasenames
	);

	// 转码器要按**源**名字判格式：`formatImageName` 只在末尾加扩展名，换个尾巴就是它
	// （词干一致 —— 连命名推过的那几秒也在）
	const sourceName = namingExt === ext
		? newFileName
		: `${newFileName.slice(0, newFileName.length - namingExt.length)}${ext}`;
	const converted = await convertImageBytes(
		app, { name: sourceName, bytes: source.bytes, folder }, plan
	);

	let finalName = newFileName;
	let finalPath = targetVaultPath;
	if (converted) {
		finalName = converted.name;
		finalPath = vaultPathFor(folder, finalName);
	} else if (planned) {
		// 名字按目标格式生成了，可它没转成（解不开 / 更大 / 编码失败）：换回原扩展名重新要个空位
		const fallback = await generateUniqueTargetPath(
			app, settings.imageNamePreset, folder, ext, now, reservedPaths, reservedBasenames
		);
		finalName = fallback.newFileName;
		finalPath = fallback.targetVaultPath;
	}

	const imported = await app.vault.createBinary(finalPath, converted?.bytes ?? source.bytes);
	if (converted) {
		// 命名时已经占过这个名字；这里再占一次只是保底，同一批里的后续图片不会与它重名
		reservedPaths.set(finalPath, '');
		reservedBasenames.set(finalName, '');
	}
	return imported;
}

/** HTML 的 `<img>` 开始标签（属性值里不含 `>`） */
const HTML_IMG_TAG_RE = /<img\b[^>]*?\/?>/gi;

/** 读标签里某个属性的值：支持双引号、单引号与不带引号三种写法 */
function htmlAttributeValue(tag: string, name: string): string | null {
	const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
	const match = re.exec(tag);
	if (!match) return null;
	return match[1] ?? match[2] ?? match[3] ?? null;
}

/**
 * 把剪贴板纯文本里的 HTML `<img src="…">` 标签改成 Markdown 图片链接。
 *
 * QQ 复制聊天记录时，图片在纯文本里是 `<img src="file://D:\…jpg" />`（`file://` 后直接跟
 * 盘符路径，路径里可能有空格）；「粘贴为聊天记录」只读纯文本，不转换成 Markdown 链接就会把
 * 标签原样写进正文。转成 `![](…)` 后由 `transferImagesInText` 走与 Ctrl+V 相同的导入流程。
 * 没有 `src` 的标签原样保留；`alt` 有值时写进方括号槽位。
 */
export function htmlImagesToMarkdown(content: string): string {
	return content.replace(HTML_IMG_TAG_RE, (tag) => {
		const src = htmlAttributeValue(tag, 'src');
		if (!src) return tag;
		const alt = htmlAttributeValue(tag, 'alt') ?? '';
		return `![${alt}](${src})`;
	});
}

/** 本机磁盘文件批量导入的一条结果：成功时 `imported` 为新写入仓库的文件，失败时为 null 与 error。 */
export interface LocalImportOutcome {
	source: string;
	imported: TFile | null;
	error?: string;
}

/**
 * 把本机磁盘上的图片文件批量导入附件夹：与外部路径导入、粘贴图片走同一条管线
 * （`importImageBytes`：命名预设、目标格式转码与优化标记、全库重名检查）。
 *
 * 单张失败只记错误并继续，其余图片照常导入；调用方按返回顺序对应请求里的路径。
 *
 * @param folder 目标附件夹（由调用方按请求里的笔记定位，见 `getTargetAttachmentFolder`）
 * @param sources 源文件绝对路径列表（按调用方顺序逐张读取）
 */
export async function importLocalPaths(
	app: App,
	settings: TransferSettings,
	folder: string,
	sources: string[]
): Promise<LocalImportOutcome[]> {
	const plan = settings.convertImportedImages === false
		? null
		: convertPlanFrom(
			settings.vaultConvertFormat,
			settings.convertQuality,
			settings.pngquantPath,
			settings.pngquantQuality
		);
	const reservedPaths = new Map<string, string>();
	const reservedBasenames = buildVaultBasenameMap(app);
	const outcomes: LocalImportOutcome[] = [];

	for (const source of sources) {
		try {
			const fileBuffer = await fs.readFile(source);
			const arrayBuffer = fileBuffer.buffer.slice(
				fileBuffer.byteOffset,
				fileBuffer.byteOffset + fileBuffer.byteLength
			);
			const imported = await importImageBytes(
				app,
				settings,
				folder,
				{ name: path.basename(source), bytes: arrayBuffer },
				plan,
				reservedPaths,
				reservedBasenames
			);
			outcomes.push({ source, imported });
		} catch (err) {
			outcomes.push({
				source,
				imported: null,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	return outcomes;
}

/**
 * 处理**一段文本**里需要导入的图片：外部绝对路径与 base64 data URI，都写入仓库、换成内部双链。
 *
 * 这是导入功能的真正内核：`transferExternalImages` 读整篇笔记调它，再写回去；
 * 「排版选中的内容」与粘贴自动修复直接把选中的那段交给它（不必碰文件）。
 *
 * 单张图失败不影响其余图片（各自 try/catch，只打日志）。
 *
 * @param reservedPaths 批次内已预留的完整路径（整库处理时跨笔记共用）
 * @param reservedBasenames 仓库级 basename 注册表（整库处理时跨笔记共用）
 * @returns 处理后的文本 + 内容是否真的改了 + **本次新建的文件**（调用方写回失败时要拿它回滚，
 *   否则会出现"图片已存入仓库、链接没有写上"的附件）
 */
export async function transferImagesInText(
	app: App,
	settings: TransferSettings,
	file: TFile,
	content: string,
	reservedPaths?: Map<string, string>,
	reservedBasenames?: Map<string, string>
): Promise<{ content: string; changed: boolean; created: TFile[] }> {
	const originalContent = content;
	const created: TFile[] = [];
	const matches = Array.from(content.matchAll(externalImageRe()));
	const dataMatches = Array.from(content.matchAll(dataImageRe()));

	if (matches.length === 0 && dataMatches.length === 0) return { content, changed: false, created };

	const currentAttachFolder = await getTargetAttachmentFolder(app, settings, file);
	const rp = reservedPaths ?? new Map<string, string>();
	// 调用方没有传入仓库级名字表时，从仓库现取一份：空表会让不同文件夹里的图片同名
	const rbn = reservedBasenames ?? buildVaultBasenameMap(app);
	// 转换计划在整批里只算一次：目标格式识别不出来（手改坏了 data.json）就是"不转"
	const plan = settings.convertImportedImages === false
		? null
		: convertPlanFrom(
			settings.vaultConvertFormat,
			settings.convertQuality,
			settings.pngquantPath,
			settings.pngquantQuality
		);

	for (const match of matches) {
		const fullMatch = match[0];
		const altPartRaw = match[1] || "";
		const rawLink = match[2] || "";
		const finalPhysicalPath = await resolvePhysicalPath(rawLink);

		if (!finalPhysicalPath) continue;

		try {
			const fileBuffer = await fs.readFile(finalPhysicalPath);
			const arrayBuffer = fileBuffer.buffer.slice(
				fileBuffer.byteOffset,
				fileBuffer.byteOffset + fileBuffer.byteLength
			);

			// 存图（起名 / 转格式 / 写入磁盘）整段复用 `importImageBytes` —— 与「粘贴图片」同一条路
			const imported = await importImageBytes(
				app,
				settings,
				currentAttachFolder,
				{ name: path.basename(finalPhysicalPath), bytes: arrayBuffer },
				plan,
				rp,
				rbn
			);
			created.push(imported);

			// `![|300](…)` 这种写法里的竖线不是说明文字的一部分，去掉它
			let altText = altPartRaw;
			if (altText.startsWith('|')) {
				altText = altText.substring(1);
			}
			// 链接用的是**最终**文件名：转了格式就是 `.webp`，没转就是原来的 `.png`
			const newLink = `![[${imported.name}${altText ? "|" + altText : ""}]]`;
			content = content.replace(fullMatch, newLink);

		} catch (err) {
			console.error(`❌ 处理图片时出错: ${finalPhysicalPath}`, err);
		}
	}

	// data URI 图片走同一条导入流程，依次解码、按命名预设存盘、替换为内部链接。
	// data URI 没有文件名，扩展名取自 MIME；最终文件名仍由 `importImageBytes` 按命名预设生成。
	for (const match of dataMatches) {
		const fullMatch = match[0];
		const decoded = decodeDataImage(match[2] ?? '');
		if (!decoded) continue;

		try {
			const imported = await importImageBytes(
				app,
				settings,
				currentAttachFolder,
				decoded,
				plan,
				rp,
				rbn
			);
			created.push(imported);

			// `![|300](data:…)` 这种写法里的竖线不是说明文字的一部分，去掉它（与外部路径的处理一致）
			const altText = (match[1] ?? '').replace(/^\|/, '');
			content = content.replace(fullMatch, `![[${imported.name}${altText ? `|${altText}` : ''}]]`);
		} catch (err) {
			console.error('❌ 处理 data URI 图片时出错', err);
		}
	}

	return { content, changed: content !== originalContent, created };
}

/**
 * 远程图片导入：Bangumi 网页里的正文图片是 `https://…jpg`，而 `transferImagesInText`
 * 只处理外部路径与 data URI，所以这里补一条**只给网页导入用**的入口。
 *
 * 不把这个逻辑放进 `transferImagesInText`：那种方式会在整库排版 / 粘贴时执行，
 * 不能让普通排版突然去下载全库的远程图片。
 */

/** 会下载进仓库的静态图片扩展名；GIF 与视频刻意不在里面（保留成链接） */
const REMOTE_IMPORT_EXT_RE = /\.(png|jpe?g|webp|bmp|heic)(?:[?#][^\s)]*)?$/i;

/** 这个远程地址是不是值得导入仓库的静态图片（GIF / 视频 / svg / avif 返回 false） */
export function isImportableRemoteImage(url: string): boolean {
	return /^https?:\/\//i.test(url.trim()) && REMOTE_IMPORT_EXT_RE.test(url.trim());
}

/** Markdown 图片里的 http(s) 地址；`![说明](<url>)` 也支持 */
export function remoteImageRe(): RegExp {
	return /!\[([^\]]*)\]\((<?https?:\/\/[^)\s]+>?)\)/gi;
}

/**
 * 把一段 Markdown 里的远程静态图片下载进附件夹，并换成内部 `![[...]]`。
 *
 * 复用 `importImageBytes` 的命名 / 转格式 / 预留逻辑，不另写一套写入磁盘规则。
 * `fetchBytes` 由调用方注入（生产用 Obsidian 的 `requestUrl`，便于测试时替换）。
 * 下载失败的图片保留原链接，不影响其余楼层。
 */
export async function transferRemoteImagesInText(
	app: App,
	settings: TransferSettings,
	file: TFile,
	content: string,
	fetchBytes: (url: string) => Promise<ArrayBuffer>
): Promise<{ content: string; changed: boolean; created: TFile[] }> {
	const originalContent = content;
	const created: TFile[] = [];
	const importedByUrl = new Map<string, string>();
	const matches = Array.from(content.matchAll(remoteImageRe()));
	if (matches.length === 0) return { content, changed: false, created };

	const currentAttachFolder = await getTargetAttachmentFolder(app, settings, file);
	const reservedPaths = new Map<string, string>();
	const reservedBasenames = buildVaultBasenameMap(app);
	const plan = settings.convertImportedImages === false
		? null
		: convertPlanFrom(
			settings.vaultConvertFormat,
			settings.convertQuality,
			settings.pngquantPath,
			settings.pngquantQuality
		);

	for (const match of matches) {
		const fullMatch = match[0];
		const altText = (match[1] ?? '').replace(/^\|/, '');
		const rawLink = (match[2] ?? '').replace(/^</, '').replace(/>$/, '');
		if (!isImportableRemoteImage(rawLink)) continue;

		// 同一张图（同一个 URL）在同一篇里可以出现多次：文件只下载一次，链接复用
		const cachedName = importedByUrl.get(rawLink);
		if (cachedName) {
			content = content.replace(fullMatch, `![[${cachedName}${altText ? `|${altText}` : ''}]]`);
			continue;
		}

		try {
				const bytes = await fetchBytes(rawLink);
				let name = 'remote-image';
				try {
					name = decodeURIComponent(new URL(rawLink).pathname.split('/').pop() || name);
				} catch {
					// URL 解析失败时用保底名；`importImageBytes` 会按扩展名补
				}
				const imported = await importImageBytes(
					app,
					settings,
					currentAttachFolder,
					{ name, bytes },
					plan,
					reservedPaths,
					reservedBasenames
				);
				created.push(imported);
				importedByUrl.set(rawLink, imported.name);
				content = content.replace(fullMatch, `![[${imported.name}${altText ? `|${altText}` : ''}]]`);
		} catch (error) {
			// 单张图失败就留着原链接；提示打到控制台，不打扰整篇导入
			console.error(`❌ 下载远程图片失败（保留链接）：${rawLink}`, error);
		}
	}

	return { content, changed: content !== originalContent, created };
}

/**
 * 丢弃**本次刚导入、还没有任何引用**的图片（写回失败时的回滚）。
 *
 * 需要回滚：导入是"先复制文件、再写回链接"两步，中间隔着异步（导入外部图片、转码、排版）。
 * 期间编辑器内容一变，调用方就不敢写回了 —— 这时文件已经躺在附件夹里，链接却永远不会出现，
 * 于是留下了一批没有任何笔记引用的附件（2026-09 用户库里的 40 张就是这样产生的）。
 *
 * 走 Obsidian 自己的删除（`fileManager.trashFile` → 用户设置的回收站）；
 * 删不动只记日志：这些文件是我们几毫秒前刚建的，不会覆盖任何已有内容。
 */
export async function discardImportedFiles(app: App, files: TFile[]): Promise<void> {
	for (const file of files) {
		try {
			await app.fileManager.trashFile(file);
		} catch (err) {
			console.error(`⚠️ 回滚导入的图片失败：${file.path}`, err);
		}
	}
}

/**
 * 处理一篇笔记里的外部绝对路径图片：复制进仓库 + 换成内部双链。
 *
 * 写盘失败时把**本次刚导入的文件**一并回滚（否则链接没有写上，附件仍留在仓库里，没有任何笔记引用它），
 * 错误照旧抛给调用方，让批量外壳去汇报。
 *
 * @returns 内容是否真的改了（调用方据此决定要不要写盘）
 */
export async function transferExternalImages(
	app: App,
	settings: TransferSettings,
	file: TFile,
	reservedPaths?: Map<string, string>,
	reservedBasenames?: Map<string, string>
): Promise<boolean> {
	const content = await app.vault.read(file);

	const { content: updated, changed, created } = await transferImagesInText(
		app, settings, file, content, reservedPaths, reservedBasenames
	);

	if (!changed) {
		// 有文件没链接（例如链接原样被替换成同名双链却没改动文字）——一样不能留
		await discardImportedFiles(app, created);
		return false;
	}

	try {
		await app.vault.modify(file, updated);
	} catch (err) {
		await discardImportedFiles(app, created);
		throw err;
	}
	return true;
}
