import { App, normalizePath } from 'obsidian';
import { MANAGED_IMAGE_EXT_RE } from './constants';

/**
 * 图片命名（从 main.ts 抽出）。
 *
 * 三件事：按预设生成文件名、判断文件名是否符合预设、保证同一个仓库里
 * 「文件名 → 路径」不冲突。**文件名在全库唯一**是这个插件的硬约束 ——
 * 裸文件名链接 `![[图.png]]` 一旦重名，笔记就可能显示成另一张图，
 * 所以这里用五层检查把重名挡在写盘之前。
 */

/** 命名只依赖这一个设置项，避免与 settings/ 循环依赖 */
export interface ImageNamingSettings {
	/** 文件名预设，支持 `{YYYY}` `{MM}` `{DD}` `{HH}` `{mm}` `{ss}` */
	imageNamePreset: string;
}

/**
 * 按预设生成文件名。
 * @param preset 形如 `Pasted image {YYYY}{MM}{DD}{HH}{mm}{ss}`
 * @param ext 扩展名（含点）
 * @param momentObj 时间来源；不传则用当前时间
 */
export function formatImageName(preset: string, ext: string, momentObj?: moment.Moment): string {
	const m = momentObj ?? window.moment();
	const replacements: Record<string, string> = {
		'{YYYY}': m.format('YYYY'),
		'{MM}': m.format('MM'),
		'{DD}': m.format('DD'),
		'{HH}': m.format('HH'),
		'{mm}': m.format('mm'),
		'{ss}': m.format('ss'),
	};
	let name = preset;
	for (const [placeholder, value] of Object.entries(replacements)) {
		name = name.split(placeholder).join(value);
	}
	// 预设被写坏、或扩展名异常长时兜住：文件名只留前 100 个字符（用户报过"名字几千字"）
	const MAX_STEM = 100;
	if (name.length > MAX_STEM) name = name.slice(0, MAX_STEM).trimEnd();
	return name + ext;
}

/**
 * 检查文件名是否已匹配预设命名格式，避免重复重命名。
 * 把预设编译成正则（占位符 → `\d{4}` / `\d{2}`，其余字符转义）。
 */
export function matchesNamePreset(fileName: string, preset: string): boolean {
	if (!preset) return false;

	const parts = preset.split(/(\{YYYY\}|\{MM\}|\{DD\}|\{HH\}|\{mm\}|\{ss\})/);
	let pattern = '^';
	for (const part of parts) {
		switch (part) {
			case '{YYYY}': pattern += '\\d{4}'; break;
			case '{MM}':   pattern += '\\d{2}'; break;
			case '{DD}':   pattern += '\\d{2}'; break;
			case '{HH}':   pattern += '\\d{2}'; break;
			case '{mm}':   pattern += '\\d{2}'; break;
			case '{ss}':   pattern += '\\d{2}'; break;
			default:
				pattern += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		}
	}
	pattern += '\\.\\w+$';

	try {
		const regex = new RegExp(pattern, 'i');
		return regex.test(fileName);
	} catch {
		return false;
	}
}

/**
 * 扫描仓库中所有受管图片，构建 basename → vaultPath 映射。
 * 这是跨文件夹去重的数据基础 —— 不依赖元数据缓存，直接读文件列表。
 * 同一 basename 对应多个文件时只留最先扫到的那个，后续的会在重命名时被判为冲突。
 */
export function buildVaultBasenameMap(app: App): Map<string, string> {
	const map = new Map<string, string>();
	for (const f of app.vault.getFiles()) {
		if (MANAGED_IMAGE_EXT_RE.test(f.name)) {
			if (!map.has(f.name)) {
				map.set(f.name, f.path);
			}
			// 同名文件：不覆盖，第一个保留，后续的会在重命名时触发冲突重命名
		}
	}
	return map;
}

/**
 * 附件夹里的完整仓库路径（根目录统一处理成不带前导斜杠）。
 *
 * 单独抽出来是因为"先算名字、再决定最终文件名"的地方有两处：正常导入用它生成目标路径，
 * 转格式之后（`img.png` → `img.webp`，见 `image/convert.ts`）也要用同一套规则重算一次。
 */
export function vaultPathFor(folder: string, fileName: string): string {
	// 先自己去掉首尾斜杠：normalizePath 对根目录（`/`）与"没有附件夹"（`''`）的返回值不同形态，
	// 而这两种情况必须生成同一种路径形态，否则"这个路径有没有被占用"的检查会两处不一致
	const clean = folder.replace(/^\/+|\/+$/g, '');
	return normalizePath(clean === '' ? fileName : `${clean}/${fileName}`);
}

/**
 * 每个仓库（App）这一次运行期间已经发出的图片名，按小写比较。
 *
 * 文件名唯一不能只靠调用方传入的两张预留表。粘贴图片与整理选中内容这两条调用路径
 * 每次都新建空表，表里既没有仓库已有的名字，也不跨批次保留：同一秒保存的两张图
 * 位于不同文件夹时都能通过检查，结果同名不同内容（2026-11 用户库中出现 615 组）。
 * 本模块按仓库记录已经发出的名字，后续请求遇到同名就推后一秒。
 * 用 WeakMap 按 App 分开存，是为了测试里每个假仓库各自独立，互不影响。
 */
const nameRegistries = new WeakMap<App, { names: Set<string>; fileCount: number }>();

/**
 * 取这个仓库的名字登记表，仓库文件数量变化时把现有文件名补登记一遍。
 *
 * 只在文件数量变化时登记：整库改名时每张图片都会走到这里，
 * 每次重新扫描仓库会让批量任务变慢（一万张图片就是一万次全表扫描）。
 */
function nameRegistry(app: App): Set<string> {
	let state = nameRegistries.get(app);
	if (!state) {
		state = { names: new Set<string>(), fileCount: -1 };
		nameRegistries.set(app, state);
	}
	const files = app.vault.getFiles();
	if (files.length !== state.fileCount) {
		for (const file of files) state.names.add(file.name.toLowerCase());
		state.fileCount = files.length;
	}
	return state.names;
}

/**
 * 生成唯一的目标路径。五层检查确保仓库内所有图片 basename 唯一：
 * ①目标路径是否已有文件  ②批次内是否已预留完整路径
 * ③批次内是否已预留 basename  ④pre-scan 得到的仓库 basename 映射（由调用方传入）
 * ⑤本次会话里已经发出去的名字（与调用方传没传表无关）
 *
 * 重名时把时间戳往后推一秒重试，直到找到空位。
 *
 * ⚠️ 调用方传的 `ext` 必须是文件**最终**的扩展名（批量重命名就是自身的扩展名；
 * 导入时交接转格式的那种方式见 `transfer.ts`：名字按目标格式生成，转码万一失败再换回原扩展名），
 * 否则两个"只差源扩展名"的名字会各自通过检查，最后写入磁盘时重名。
 */
export async function generateUniqueTargetPath(
	app: App,
	preset: string,
	currentAttachFolder: string,
	ext: string,
	startTime: moment.Moment,
	reservedPaths: Map<string, string>,
	reservedBasenames: Map<string, string>
): Promise<{ newFileName: string; targetVaultPath: string }> {
	const issuedNames = nameRegistry(app);
	const currentTime = startTime.clone();
	const MAX_ATTEMPTS = 100000;
	let attempts = 0;
	while (attempts < MAX_ATTEMPTS) {
		const newFileName = formatImageName(preset, ext, currentTime);
		const targetVaultPath = vaultPathFor(currentAttachFolder, newFileName);
		const nameKey = newFileName.toLowerCase();
		// ①目标路径是否已有文件
		if (app.vault.getAbstractFileByPath(targetVaultPath)) {
			currentTime.add(1, 'seconds'); attempts++; continue;
		}
		// ②批次内是否已预留该完整路径
		if (reservedPaths.has(targetVaultPath)) {
			currentTime.add(1, 'seconds'); attempts++; continue;
		}
		// ③批次内是否已预留该 basename（跨文件夹去重）
		if (reservedBasenames.has(newFileName)) {
			currentTime.add(1, 'seconds'); attempts++; continue;
		}
		// ⑤本次运行已经发出的名字（调用方传入空表时，这一条仍然生效）
		if (issuedNames.has(nameKey)) {
			currentTime.add(1, 'seconds'); attempts++; continue;
		}
		issuedNames.add(nameKey);
		reservedPaths.set(targetVaultPath, '');
		reservedBasenames.set(newFileName, '');  // '' = auto-generated name
		return { newFileName, targetVaultPath };
	}
	throw new Error('无法生成唯一文件名：超过最大尝试次数');
}
