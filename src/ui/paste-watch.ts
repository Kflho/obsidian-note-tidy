import type { Editor, MarkdownFileInfo, MarkdownView, Plugin, TFile } from 'obsidian';
import { Notice } from 'obsidian';
import type { ImageTransferSettings } from '../settings';
import type { PasteImage, TaskActions } from '../tasks';
import { PasteTakeoverHint, imageFilesFromClipboard, pastedImageName } from './paste-images';
import { isCopyingImages } from '../image/clipboard';
import { debugTrace } from '../debug-log';

/**
 * 粘贴后的自动处理：只在粘贴范围内执行（三个开关见 `pasteFixPlanFrom`）。
 *
 * 粘贴范围由粘贴前的光标位置与粘贴后的光标位置确定，因此不必判断
 * "一条消息的正文到哪儿结束"，也不会改动笔记其余部分。处理规则登记在
 * `docs/reference_docs/rule-registry.ts` 的 `cross.auto-fix-paste`。
 *
 * ## 流程
 *
 * 1. `editor-paste`：登记粘贴起点。此时剪贴板内容还没写入文档（由 CodeMirror 的处理器插入），
 *    本插件不阻止这次粘贴。
 * 2. `editor-change`：把 `[粘贴起点, 光标处)` 交给 `ImageTasks.fixPastedRange`，由 `fixPastedRange`
 *    按开关执行三项：导入外部图片（`file:///D:\…` 换成内部链接）、排版、套用默认尺寸（`|宽x高`）。
 *    三项合并在同一次写回里，不写盘，撤销一次一起回退。
 * 3. 保底定时器（`PASTE_FALLBACK_MS`）：编辑器一直没有变化时丢弃等待记录。
 *
 * ## 粘贴图片的尺寸
 *
 * `PasteSizeWatcher` 在粘贴后的若干秒内，每次编辑器变化都重新交出 `[起点, 光标处)`：
 * 一次粘贴可能分几次写入编辑器（逐张存盘 / 转码，每存好一张才插一条链接），
 * 取到一次就结束会漏掉后面的图片。本插件接管的粘贴由 `fixPastedRange` 一次处理完，
 * 其余粘贴由 `sizePastedRange` 处理；其他插件接管粘贴时同样要处理尺寸。
 */

/** 等待记录的最长存活时间：超时仍未等到编辑器变化就丢弃 */
export const PASTE_FALLBACK_MS = 5000;

/** 「粘贴的图片套用默认尺寸」的等待记录：编辑器连续这么久没有变化就丢弃 */
export const PASTE_SIZE_IDLE_MS = 5000;

/** 等待记录的总时长上限：持续编辑也不会无限延长 */
export const PASTE_SIZE_MAX_MS = 20000;

/** 一次粘贴的位置：编辑器实例与起点偏移 */
export interface PasteTarget {
	editor: Editor;
	file: TFile;
	/** 粘贴起点（粘贴前选区 / 光标的字符偏移） */
	start: number;
}

export interface PasteFixSchedulerOptions {
	/** 时间到了 / 编辑器变了：把等待记录交给调用方（由调用方读回粘贴范围的文字并处理） */
	take: (target: PasteTarget) => void;
	/** 保底时长，默认 `PASTE_FALLBACK_MS` */
	fallbackMs?: number;
	/** 定时器（测试里换成手动控制） */
	setTimer?: (handler: () => void, ms: number) => number;
	clearTimer?: (id: number) => void;
}

/**
 * 等待表：按笔记路径登记，一篇只保留最后一条等待记录。
 *
 * 一条等待记录只有两种结果：编辑器变化（`onEditorChange` 取出记录交给调用方）或超时
 * （保底定时器丢弃记录）。回调之前先移除记录：本插件自己的 `replaceRange`
 * 同样会触发 `editor-change`，不移除会重复处理。
 */
export class PasteFixScheduler {
	private readonly pending = new Map<string, { target: PasteTarget; timer: number }>();
	private readonly take: (target: PasteTarget) => void;
	private readonly fallbackMs: number;
	private readonly setTimer: (handler: () => void, ms: number) => number;
	private readonly clearTimer: (id: number) => void;

	constructor(options: PasteFixSchedulerOptions) {
		this.take = options.take;
		this.fallbackMs = options.fallbackMs ?? PASTE_FALLBACK_MS;
		this.setTimer = options.setTimer ?? ((handler, ms) => window.setTimeout(handler, ms));
		this.clearTimer = options.clearTimer ?? ((id) => { window.clearTimeout(id); });
	}

	/** 还在等编辑器变化的记录数（测试与调试用） */
	get size(): number {
		return this.pending.size;
	}

	/** 登记一次粘贴：编辑器变化后交出等待记录 */
	schedule(target: PasteTarget): void {
		this.forget(target.file.path);
		const timer = this.setTimer(() => { this.forget(target.file.path); }, this.fallbackMs);
		this.pending.set(target.file.path, { target, timer });
	}

	/**
	 * 编辑器内容变化：等待表里有这篇笔记的记录时，交出记录并返回 true。
	 *
	 * @param editor 发生变化的编辑器实例。与登记时的实例不同（换了面板 / 弹出窗口）时返回 false，
	 *   避免用其他文档的偏移改动这篇笔记
	 */
	onEditorChange(editor: Editor, file: TFile): boolean {
		const entry = this.pending.get(file.path);
		if (!entry) return false;
		if (entry.target.editor !== editor) return false;
		this.forget(file.path);
		this.take(entry.target);
		return true;
	}

	/** 插件卸载：清除所有等待记录，之后不再处理 */
	dispose(): void {
		for (const path of [...this.pending.keys()]) {
			this.forget(path);
		}
	}

	/** 移除一条等待记录（连同它的保底定时器） */
	private forget(path: string): void {
		const entry = this.pending.get(path);
		if (!entry) return;
		this.pending.delete(path);
		this.clearTimer(entry.timer);
	}
}

/** 光标 / 选区在编辑器里的字符偏移；取不到时返回 0，粘贴范围读成空，不做修改 */
function offsetOf(editor: Editor, which: 'from' | 'to'): number {
	try {
		return editor.posToOffset(editor.getCursor(which));
	} catch {
		return 0;
	}
}

/**
 * 把剪贴板里的图片读成字节再交给任务层（`ImageTasks.pasteImages`）。
 *
 * 读不出来的图片只记录日志并跳过，其余图片照常处理（与导入流程一致）。
 * 本段代码**不 await**（事件处理器是同步的），但保证顺序：一张一张读、读完整批再写正文。
 */
async function pasteImagesFromClipboard(
	actions: TaskActions,
	file: TFile,
	editor: Editor,
	from: number,
	to: number,
	files: File[],
	text: string
): Promise<void> {
	debugTrace('pasteFromClipboard.start', {
		file: file.path, from, to, text,
		files: files.map(f => ({ name: f.name, type: f.type, size: f.size })),
		docAround: editor.getValue().slice(Math.max(0, from - 40), from + 120),
	});
	const images: PasteImage[] = [];
	for (const file of files) {
		try {
			images.push({ name: pastedImageName(file), bytes: await file.arrayBuffer() });
		} catch (err) {
			debugTrace('pasteFromClipboard.readFail', { name: file.name, error: String(err) });
			console.error(`❌ 读不出剪贴板里的这张图: ${file.name}`, err);
		}
	}
	try {
		await actions.pasteImages(file, editor, from, to, images, text);
		debugTrace('pasteFromClipboard.done', { names: images.map(image => image.name) });
	} catch (err) {
		debugTrace('pasteFromClipboard.error', {
			error: err instanceof Error ? err.message : String(err),
			stack: err instanceof Error ? err.stack : '',
		});
		throw err;
	}
}

export interface PasteSizeWatcherOptions {
	/** 编辑器连续多久没有变化就丢弃等待记录，默认 `PASTE_SIZE_IDLE_MS` */
	idleMs?: number;
	/** 等待记录的总时长上限，默认 `PASTE_SIZE_MAX_MS` */
	maxMs?: number;
	/** 定时器（测试里换成手动控制） */
	setTimer?: (handler: () => void, ms: number) => number;
	clearTimer?: (id: number) => void;
	/** 取当前时刻（只用于总时长上限；测试里注入假时钟） */
	now?: () => number;
}

/**
 * 「粘贴进来的图片套用默认尺寸」的等待表：按笔记路径登记，一篇只保留最后一条记录。
 *
 * 与 `PasteFixScheduler` 的区别是不在第一次变化后结束：一次粘贴可能分几次写入编辑器
 * （粘贴多张图时逐张存盘 / 转码，每存好一张才插一条链接），因此在编辑器连续 `idleMs`
 * 没有变化之前，每次变化都重新交出 `[起点, 光标处)`。重复执行幂等（已有尺寸的图片不再改动）；
 * 总时长不超过 `maxMs`。回调前先移除记录，理由同 `PasteFixScheduler`。
 */
export class PasteSizeWatcher {
	private readonly pending = new Map<string, { target: PasteTarget; timer: number; startedAt: number }>();
	private readonly idleMs: number;
	private readonly maxMs: number;
	private readonly setTimer: (handler: () => void, ms: number) => number;
	private readonly clearTimer: (id: number) => void;
	private readonly now: () => number;

	constructor(options: PasteSizeWatcherOptions = {}) {
		this.idleMs = options.idleMs ?? PASTE_SIZE_IDLE_MS;
		this.maxMs = options.maxMs ?? PASTE_SIZE_MAX_MS;
		this.setTimer = options.setTimer ?? ((handler, ms) => window.setTimeout(handler, ms));
		this.clearTimer = options.clearTimer ?? ((id) => { window.clearTimeout(id); });
		this.now = options.now ?? (() => Date.now());
	}

	/** 还在等待的记录数（测试与调试用） */
	get size(): number {
		return this.pending.size;
	}

	/** 登记一次粘贴：后面的每一次编辑器变化都重新计时 */
	schedule(target: PasteTarget): void {
		this.forget(target.file.path);
		const entry = { target, timer: 0, startedAt: this.now() };
		this.pending.set(target.file.path, entry);
		this.arm(target.file.path, entry);
	}

	/**
	 * 编辑器内容变化：等待表里有这篇笔记的记录时重新计时，交出记录并返回该记录。
	 *
	 * 与文本修复的等待表同一套判定：笔记不一致、编辑器实例不一致（换了面板 / 弹出窗口）
	 * 时返回 null，避免用其他文档的偏移改动这篇笔记。
	 */
	onEditorChange(editor: Editor, file: TFile): PasteTarget | null {
		const entry = this.pending.get(file.path);
		if (!entry || entry.target.editor !== editor) return null;

		// 超过总时长上限：丢弃等待记录（用户可能已经在别处编辑）
		if (this.now() - entry.startedAt > this.maxMs) {
			this.forget(file.path);
			return null;
		}

		this.arm(file.path, entry);
		return entry.target;
	}

	/** 插件卸载：清除所有等待记录，卸载之后不再处理 */
	dispose(): void {
		for (const path of [...this.pending.keys()]) {
			this.forget(path);
		}
	}

	/** 重新计时（每一次编辑器变化都算一次活动） */
	private arm(path: string, entry: { timer: number }): void {
		this.clearTimer(entry.timer);
		entry.timer = this.setTimer(() => { this.forget(path); }, this.idleMs);
	}

	/** 移除一条等待记录（连同它的定时器） */
	private forget(path: string): void {
		const entry = this.pending.get(path);
		if (!entry) return;
		this.pending.delete(path);
		this.clearTimer(entry.timer);
	}
}

/**
 * 注册粘贴相关的三项处理（main.ts 调用）：
 *
 * 1. **粘贴图片由本插件接管**（`takeOverImagePaste`，默认开）：剪贴板里带图片文件时自己存，
 *    避免其他插件的并发粘贴丢图（见 `ui/paste-images.ts`）；
 * 2. **粘贴后自动处理粘贴范围**（`ImageTasks.fixPastedRange`）：导入外部图片
 *    （`autoTransferImagesOnPaste`）、排版（`autoFixChatLogOnPaste`）、套用默认尺寸
 *    （`autoSetImageSizeOnPaste`）三项各自受对应开关控制，一次写回；
 * 3. **其他插件的粘贴只补尺寸**（`sizePastedRange`）：粘贴范围由其他插件写入，本插件只处理尺寸。
 *
 * 后两项共用同一套范围判定（`[粘贴起点, 光标处)`）。
 *
 * @param getSettings 开关实时读取（设置面板改完立刻生效，不用重载插件）
 */
export function registerPasteAutoFix(
	plugin: Plugin,
	actions: TaskActions,
	getSettings: () => ImageTransferSettings
): void {
	// 文本处理：把粘贴范围交给任务层（三项开关见 `pasteFixPlanFrom`；三项全关时任务层直接返回）
	const pendingTextFix: { target: PasteTarget | null } = { target: null };
	const scheduler = new PasteFixScheduler({ take: (target) => { pendingTextFix.target = target; } });
	plugin.register(() => { scheduler.dispose(); });

	// 尺寸处理：按等待表执行（见 `PasteSizeWatcher`），与文本处理互不影响
	const sizeWatcher = new PasteSizeWatcher();
	plugin.register(() => { sizeWatcher.dispose(); });

	// 「其他插件已接管这次粘贴」的提醒（一次会话只说一次）：见 `PasteTakeoverHint`
	const takeoverHint = new PasteTakeoverHint(message => { new Notice(message); });

	// ① 粘贴：剪贴板里带图片文件时由本插件存图并写正文，
	//    否则登记粘贴位置，等编辑器变化后再处理。
	const handlePaste = (evt: ClipboardEvent, editor: Editor, info: MarkdownView | MarkdownFileInfo): void => {
		const file = info.file ?? null;
		if (!file) return;

		const start = Math.min(offsetOf(editor, 'from'), offsetOf(editor, 'to'));
		const takeover = getSettings().takeOverImagePaste !== false;
		const clipboardImages = takeover ? imageFilesFromClipboard(evt.clipboardData) : [];
		debugTrace('handlePaste', {
			prevented: evt.defaultPrevented, takeover,
			images: clipboardImages.map(f => ({ name: f.name, type: f.type, size: f.size })),
			start, to: Math.max(offsetOf(editor, 'from'), offsetOf(editor, 'to')),
			text: evt.clipboardData?.getData('text/plain') ?? '',
			items: evt.clipboardData?.items ? Array.from({ length: evt.clipboardData.items.length }, (_, i) => {
				const item = evt.clipboardData?.items?.[i];
				return item ? { kind: item.kind, type: item.type, hasFile: item.getAsFile() !== null } : null;
			}) : [],
			types: evt.clipboardData?.types ?? [],
			docAround: editor.getValue().slice(Math.max(0, start - 40), start + 120),
		});

		// 复制仍在进行：剪贴板里可能还是上一张图片，本次粘贴先拦截，避免存入旧图片。
		if (takeover && clipboardImages.length > 0 && isCopyingImages()) {
			evt.preventDefault();
			new Notice('图片正在复制，请稍候再粘贴。');
			return;
		}

		// 其他插件已接管这次粘贴：不重复保存图片（会存两份）。一次粘贴多张时给出提示：
		// 其他插件的实现会因重名丢图，关闭它的开关在自身的设置里；单张不会重名，不必提示。
		if (takeover && evt.defaultPrevented && clipboardImages.length > 1) {
			takeoverHint.maybeShow();
		}

		// 剪贴板里带图片文件、且没有其他插件处理这次粘贴时，由本插件一张一张存盘
		// （其他插件的自动粘贴并发执行，一次粘贴多张会因重名丢图）。
		// 尺寸与排版随后在 `pasteImages` 里一起完成，不再经过下面两项处理。
		if (!evt.defaultPrevented && clipboardImages.length > 0) {
			evt.preventDefault();
			const to = Math.max(offsetOf(editor, 'from'), offsetOf(editor, 'to'));
			const text = evt.clipboardData?.getData('text/plain') ?? '';
			void pasteImagesFromClipboard(actions, file, editor, start, to, clipboardImages, text);
			return;
		}

		// 尺寸：无论谁接管这次粘贴都要处理。其他插件接管时同样会把图片存入仓库、
		// 把链接写入正文，那些图片同样需要套用默认尺寸
		if (getSettings().autoSetImageSizeOnPaste === true) {
			sizeWatcher.schedule({ editor, file, start });
		}

		// 文本处理不同：其他插件已接管这次粘贴时不参与
		// （写入的内容不一定是剪贴板里的内容，排版没有意义）
		if (evt.defaultPrevented) return;
		scheduler.schedule({ editor, file, start });
	};

	plugin.registerEvent(plugin.app.workspace.on('editor-paste', handlePaste));

	// ② 粘贴写入编辑器：等待表里有这篇笔记的记录就交出记录
	const handleEditorChange = (editor: Editor, info: MarkdownView | MarkdownFileInfo): void => {
		const file = info.file ?? null;
		if (!file) return;

		pendingTextFix.target = null;
		const textHit = scheduler.onEditorChange(editor, file);
		// `take` 是同步回调：上面这一句返回时槽里已经放好了结果。
		// （断言是因为 TS 的控制流分析看不到回调里的赋值，直接读会窄化成 null）
		const fixTarget = pendingTextFix.target as PasteTarget | null;
		const sizeTarget = sizeWatcher.onEditorChange(editor, file);

		// 本插件接管的粘贴：把粘贴范围交给任务层（导入外部图片 / 排版 / 套用默认尺寸，一次写回），
		// 尺寸由任务层一并处理，不再单独执行
		debugTrace('editorChange', {
			file: file.path, textHit, hasFixTarget: fixTarget !== null,
			fixStart: fixTarget ? fixTarget.start : null, hasSizeTarget: sizeTarget !== null,
			docAround: editor.getValue().slice(Math.max(0, fixTarget ? fixTarget.start : 0), (fixTarget ? fixTarget.start : 0) + 160),
		});
		if (textHit && fixTarget) {
			void actions.fixPastedRange(fixTarget.file, fixTarget.editor, fixTarget.start);
			return;
		}
		if (sizeTarget) void actions.sizePastedRange(sizeTarget.editor, sizeTarget.start);
	};

	plugin.registerEvent(plugin.app.workspace.on('editor-change', handleEditorChange));
}
