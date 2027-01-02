/**
 * 「粘贴图片」：剪贴板里的图片文件由本插件自己接管。
 *
 * 接管理由与重名丢图的问题见 `docs/reference_docs/rule-registry.ts` 的 `image.paste-images`。
 * 本模块按笔记里已有的命名规则一张一张存盘，名字不重复。
 *
 * ## 分工
 *
 * 本段代码只放**纯函数**（挑出剪贴板里的图、拼要写进正文的文字），
 * 写入磁盘与写正文在 `tasks.ts` 的 `ImageTasks.pasteImages` / 存图在 `image/transfer.ts`
 * 的 `importImageBytes`，事件接线在 `ui/paste-watch.ts`。
 */

/** 图片扩展名（小写，不带点）：按 MIME 保底补文件名时用 */
const EXTENSION_BY_MIME: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/jpg': 'jpg',
	'image/gif': 'gif',
	'image/bmp': 'bmp',
	'image/webp': 'webp',
	'image/heic': 'heic',
	'image/heif': 'heic',
	'image/avif': 'avif',
};

/** 受管的图片扩展名（剪贴板里没有 MIME 时按它判断） */
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'heic', 'heif', 'avif'];

/** 这张剪贴板里的图算不算我们要接管的图片 */
export function isImageFile(file: File): boolean {
	const type = (file.type ?? '').toLowerCase();
	if (type.startsWith('image/')) return true;
	const dot = file.name.lastIndexOf('.');
	if (dot <= 0) return false;
	return IMAGE_EXTENSIONS.includes(file.name.substring(dot + 1).toLowerCase());
}

/**
 * 剪贴板里的图片文件（按剪贴板里的先后顺序）。
 *
 * 先看 `items`（它有 `kind`，能区分"图片文件"与"文本"），拿不到再退回 `files`
 * —— 两条路给的是同一批文件，不要合并，否则会存两遍。
 */
export function imageFilesFromClipboard(clipboard: DataTransfer | null): File[] {
	if (!clipboard) return [];

	const fromItems: File[] = [];
	if (clipboard.items) {
		for (let i = 0; i < clipboard.items.length; i++) {
			const item = clipboard.items[i];
			if (!item || item.kind !== 'file') continue;
			const file = item.getAsFile();
			if (file && isImageFile(file)) fromItems.push(file);
		}
	}
	if (fromItems.length > 0) return fromItems;

	const fromFiles: File[] = [];
	if (clipboard.files) {
		for (let i = 0; i < clipboard.files.length; i++) {
			const file = clipboard.files[i];
			if (file && isImageFile(file)) fromFiles.push(file);
		}
	}
	return fromFiles;
}

/**
 * 这张图存进仓库时用什么名字（命名模板靠扩展名判"要不要转格式"）。
 *
 * 剪贴板里的图常常没有文件名、或只有 `image` 这种没有扩展名的名字，那时按 MIME 补一个；
 * 实在识别不出来就给 `pasted-image.png`（存图那一步还会按魔数再判断一次，识别不出就保持原样）。
 */
export function pastedImageName(file: File): string {
	const raw = file.name ?? '';
	// 剪贴板里偶尔给的是 data URL / 超长路径（几千字），不能原样当文件名
	const name = raw.length > 80 || raw.startsWith('data:')
		? ''
		: raw.replace(/[\\/:*?"<>|]/g, '').trim();
	const dot = name.lastIndexOf('.');
	if (dot > 0 && dot < name.length - 1) return name;

	const extension = EXTENSION_BY_MIME[(file.type ?? '').toLowerCase()] ?? 'png';
	return name === '' ? `pasted-image.${extension}` : `${name}.${extension}`;
}

/**
 * 接管这次粘贴后要写进正文的内容：**剪贴板的文字在前、图片链接在后**（各占一行）。
 *
 * 图片与文字的相对位置剪贴板里给不出来（`text/plain` 里没有图片占位符），
 * 所以只能是"文字 + 图"；要精确摆放，粘完再用「排版选中内容」或聊天记录排版去排。
 *
 * 粘贴进 GFM 表格单元格时（`inTableRow`）行间用 `<br>` 分隔：单元格里的原始换行会把表格行切断，
 * 后面的图片落到表格外、显示不出来。
 */
export function buildPasteText(text: string, links: string[], inTableRow = false): string {
	const separator = inTableRow ? '<br>' : '\n';
	const body = links.join(separator);
	const head = inTableRow ? text.replace(/\r?\n/g, '<br>') : text;
	if (body === '') return head;
	if (head === '') return body;
	return head.endsWith(separator) ? `${head}${body}` : `${head}${separator}${body}`;
}

/**
 * 「其他插件已接管这次粘贴」的提醒：**一次会话只说一次**。
 *
 * 本插件接管粘贴的前提是其他插件没有处理这次粘贴（其他插件 `preventDefault` 了就说明它已经在存这些图了，
 * 我们再动手就会存两份）。可那个实现一次粘多张会重名丢图（2026-09 用户实测
 * "粘两张只剩第一张"），而它的开关在自己的设置里 —— 不说一句，用户只会觉得我们的接管失效了。
 *
 * 提醒里点名「Never process filenames」，是因为那是唯一能让对方让开的开关
 * （Image Converter 里那一项只作用于它的自动粘贴 / 拖放，右键与批量功能都还在）。
 * 这句话只是文案：本插件没有任何对它的调用或读取，它没装也照常提示。
 */
export class PasteTakeoverHint {
	private shown = false;
	private readonly notify: (message: string) => void;

	constructor(notify: (message: string) => void) {
		this.notify = notify;
	}

	/** 提示一次「其他插件已接管这次粘贴」；本会话已经提示过就什么都不做 */
	maybeShow(): void {
		if (this.shown) return;
		this.shown = true;
		this.notify('其他插件已接管图片粘贴。如需 Note Tidy 处理，请在该插件设置中将「Never process filenames」设为 *。');
	}

	/** 忘掉"已经提示过"（测试用） */
	forget(): void {
		this.shown = false;
	}
}
