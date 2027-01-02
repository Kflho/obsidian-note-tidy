import { App, MarkdownView, Notice, TFile, requestUrl } from 'obsidian';
import type { Editor, EditorPosition } from 'obsidian';
import type { BatchContext, BatchRunner } from './batch';
import { copyImageFiles } from './image/clipboard';
import { describeCopyResult, resolveImagePlan } from './image/copy';
import { buildRichContent } from './image/rich-copy';
import type { CopySelection } from './image/rich-copy';
import type { ImageRef } from './image/scan';
import { buildBasenameIndex, collectLinkedImageFiles, resolveImageLink } from './image/links';
import { buildVaultBasenameMap } from './image/naming';
import { getTargetAttachmentFolder } from './image/attachment-folder';
import { formatLabel, optimizeVaultImage, selectPendingImages, SAME_FORMAT_MIN_SAVING } from './image/convert';
import type { ConvertPlan } from './image/convert';
import { probePngquant } from './image/pngquant';
import { organizeNoteImages } from './image/organize';
import { countImages, fixImageLinkFormats, renameGarbledImages, renameImagesToPreset } from './image/rename';
import { applyImageSize, defaultImageLink, pastedImageSizeOptions, validateImageSize } from './image/size';
import type { ImageSizeOptions } from './image/size';
import { rewriteNoteImageLinks, sourceBaseName } from './image/local-import';
import type { LocalImportMapping } from './image/local-import';
import type {
	LocalImportItemResult,
	LocalImportRequest,
	LocalImportResponse,
	LocalNoteRewriteResult,
	LocalTidyResponse,
} from './api/local-api';
import {
	chooseKeeper,
	collectImageTargets,
	findIdenticalGroups,
	groupByFolderAndSize,
	isManagedImageExtension,
	rewriteImageReferences,
} from './image/dedupe';
import { isImageFileName, selectUnusedImages } from './image/unused';
import type { ImageLinkResolver, ReferenceDocument } from './image/unused';
import type { ImageEntry } from './image/dedupe';
import {
	discardImportedFiles,
	htmlImagesToMarkdown,
	importImageBytes,
	importLocalPaths,
	transferExternalImages,
	transferImagesInText,
	transferRemoteImagesInText,
} from './image/transfer';
import { formatChatLog, looksLikeChatLog, parseMentionNames, plainContentOptions, resolveIndent, stripLeadingMentions } from './text/chat-log';
import type { ChatLogOptions } from './text/chat-log';
import { formatBangumiPosts, looksLikeBangumiLog, titleAsFileName } from './text/bangumi';
import type { BangumiPost } from './text/bangumi';
import { extractBangumiPageUrls, parseBangumiPage, parseBangumiUrl } from './text/bangumi-page';
import { dedentBy, keepEdgeNewlines, placeBlockAt, resolveRangeIndent, shiftBlockTo } from './text/context-indent';
import { getBangumiOptions, getSpacingOptions, pasteFixPlanFrom, resolveConvertPlan } from './settings';
import type { ImageTransferSettings } from './settings';
import { resolveLeadingIndentMode } from './text/indent';
import { isTableLineAt } from './text/line-scan';
import { formatNoteText } from './text/pipeline';
import type { TextPipelineOptions } from './text/pipeline';
import { ConfirmRenameModal } from './ui/confirm-rename-modal';
import { BangumiImportModal } from './ui/bangumi-import-modal';
import { MenuManageModal } from './ui/menu-manage-modal';
import { lastDetectedMenuEntries } from './ui/image-menu';
import { createCommandRegistry, parseAddedCommands, serializeAddedCommands } from './ui/menu-commands';
import { MENU_SCOPES, parseHiddenItems, serializeHiddenItems } from './ui/menu-hidden';
import type { MenuScope } from './ui/menu-hidden';
import { ImageSizeModal } from './ui/image-size-modal';
import { buildPasteText } from './ui/paste-images';
import type { StatusBarProgress } from './ui/progress';
import { debugTrace } from './debug-log';

/**
 * 任务编排（从 main.ts 抽出）。
 *
 * 命令面板、右键菜单、弹窗确认后三条路最终都放到这里，每种操作只有一份实现。
 * 每个任务都只管两件事：**这一批要做什么**、**结果怎么汇报**；
 * 互斥锁、通知屏蔽、进度、出错处理都在 batch.ts 的壳里。
 */

/** 「粘贴图片」要存的一张图：剪贴板里的文件名 + 字节（由 `ui/paste-watch.ts` 读出来） */
export interface PasteImage {
	name: string;
	bytes: ArrayBuffer;
}

/** 一段内容要做的几项处理（导入外部图片 / 排版 / 套用默认尺寸，各自按开关执行）：`PasteFixPlan` 就是这个形状 */
interface RangeFixPlan {
	transfer: boolean;
	typeset: boolean;
	size: ImageSizeOptions | null;
}

/** 一段内容修完之后的状态 */
interface RangeFixResult {
	status: 'fixed' | 'unchanged' | 'skipped';
	/** 该范围是否按聊天记录排版（决定提示语） */
	chatLog: boolean;
	/** 这一次导入仓库的图片数 */
	imported: number;
}

/** 「排版选中内容」这一项：导入外部图片与排版，**不改图片尺寸**（手动改尺寸有专门的命令与菜单项） */
const SELECTION_FIX_PLAN: RangeFixPlan = { transfer: true, typeset: true, size: null };

/** 菜单只需要这个接口，不关心任务怎么实现（也让菜单能单独测） */
export interface TaskActions {	/** 转换外部绝对路径图片（逐篇，单篇失败不拖垮整批） */
	transferExternal(files: TFile[], where: string): Promise<void>;
	/** 重命名笔记里的乱码图片 */
	renameGarbled(files: TFile[], where: string): Promise<void>;
	/** 把笔记里引用的图片统一改成预设命名 */
	renameToPreset(files: TFile[], where: string, force: boolean): Promise<void>;
	/** 整理图片位置：把别处的图片复制进本笔记的附件夹 */
	organizeImages(files: TFile[], where: string): Promise<void>;
	/** 打开「图片大小」弹窗 */
	openImageSize(files: TFile[], scopeLabel: string): void;
	/** 快速设置一篇笔记的图片大小：直接用设置里的默认尺寸，不弹窗 */
	quickSetImageSize(file: TFile): Promise<void>;
	/** 快速修复聊天记录：转换本文件内的外部图片 + 修复排版（两步一次做完） */
	quickFixChatLog(file: TFile | null): Promise<void>;
	/** 只排版**选中的那段内容**（转换选区里的外部图片 + 修复排版），笔记其余部分不动 */
	typesetSelection(file: TFile, editor: Editor): Promise<void>;
	/** 粘贴为聊天记录：读剪贴板，按完整聊天记录格式粘到光标处 */
	pasteAsChatLog(file: TFile, editor: Editor): Promise<void>;
	/** 从 Bangumi 讨论页网址导入：抓网页、排版、插到当前光标（命令面板入口） */
	importBangumiTopic(): Promise<void>;
	/** 粘贴自动修复：处理刚粘进来的这一部分 `[start, 光标处)`（导入外部图片 / 排版 / 套用默认尺寸三项，各自受对应开关控制） */
	fixPastedRange(file: TFile, editor: Editor, start: number): Promise<boolean>;
	/** 粘贴进来的这一部分里的图片按默认尺寸加上 `|宽x高`（只改这一部分，不写盘） */
	sizePastedRange(editor: Editor, start: number): Promise<boolean>;
	/** 粘贴图片由本插件接管：存图（一张一张、名字不重复、转成目标格式）+ 把文字与链接写进正文 */
	pasteImages(
		file: TFile,
		editor: Editor,
		from: number,
		to: number,
		images: PasteImage[],
		text: string
	): Promise<boolean>;
	/** 复制图片到系统剪贴板（可在文件夹里粘出文件，聊天窗口里贴出图片） */
	copyImages(file: TFile, refs: ImageRef[], selection?: CopySelection | null): Promise<void>;
	/** 打开右键菜单管理面板（按来源看菜单项、开关显示、追加命令）；scope 指定打开时选中的菜单 */
	openMenuManager(scope?: MenuScope): void;
	/** 修复排版（空格 / 缩进 / 聊天记录 / 标签 / 公式） */
	typeset(files: TFile[], where: string): Promise<void>;
	/** 把全库"不是目标格式"的图片转换成目标格式（命令面板入口） */
	convertEntireVault(): Promise<void>;
	/** 转换当前笔记里引用的图片（命令面板入口）：想先在一篇笔记上试就用它 */
	convertNoteImages(file: TFile | null): Promise<void>;
	/** 整理图片：转换图片格式 + 合并内容相同的重复图片 + 清理未引用的图片（命令 / 右键菜单 / 左侧栏图标共用） */
	tidyImages(confirm?: boolean): Promise<void>;
	/** 清理未引用的图片（先弹确认框，再执行）：扫描整个仓库的笔记与 canvas 中的引用 */
	clearUnusedImagesWithConfirm(): Promise<void>;
}

/** 转换前确认弹窗里那句警告（当前笔记 / 整个仓库共用） */
const CONVERT_WARNING = '转换会重写图片文件并修改扩展名；动图与已优化过的图片保持原样。';

/** 同格式压缩收益门槛的百分比（提示文案用） */
const SAME_FORMAT_MIN_SAVING_PERCENT = Math.round(SAME_FORMAT_MIN_SAVING * 100);

/** 目标格式选了 pngquant、系统里又找不到它时说的话（安装方式与路径设置都写清楚） */
const PNGQUANT_MISSING_MESSAGE = '未找到 pngquant。请安装 pngquant，或在设置中填写其路径。';

/** 转换一次要用的东西：目标格式 + 质量 + 格式标签（两条转换命令与「整理图片」共用） */
interface ConversionReady {
	plan: ConvertPlan;
	label: string;
}

/** 全库文档对图片文件名的引用统计（见 `countDocumentUsages`） */
interface DocumentUsage {
	/** 这个文件名被几篇文档引用（大小写不敏感） */
	count: (name: string) => number;
	/** 是不是每一篇都读到了；有读不出来的就是 false，调用方据此退回"只复制" */
	complete: boolean;
}

/**
 * 统计"每个图片文件名被几篇文档（笔记 + canvas）引用"。
 *
 * 「整理图片位置」用它判断一张图**除了本笔记还有没有别人在用**：有别人用就复制一份给本笔记
 * （源文件留在原地），只有本笔记用就直接移入（不留无人管理的重复图片）。
 *
 * 与「整理图片」那一步的引用计数**故意不同**：那边数的是"被引用了几次"（同目录查重时决定留哪张），
 * 本段代码数的是"有几篇文档在引用"，所以按**文档**去重 —— 一篇笔记里引同一张图三次仍然只算一篇。
 * 读不出来的文档当作"它引用了一切"（`complete: false`）：读不到就不能断言没人用。
 */
async function countDocumentUsages(app: App): Promise<DocumentUsage> {
	const usage = new Map<string, number>();
	let complete = true;

	for (const doc of app.vault.getFiles()) {
		if (doc.extension !== 'md' && doc.extension !== 'canvas') continue;
		let text: string;
		try {
			text = await app.vault.read(doc);
		} catch (err) {
			complete = false;
			console.error(` 读不出 ${doc.path}，无法确认图片还有没有别人在用`, err);
			continue;
		}
		for (const name of new Set(collectImageTargets(text))) {
			usage.set(name, (usage.get(name) ?? 0) + 1);
		}
	}

	return { count: (name: string) => usage.get(name.toLowerCase()) ?? 0, complete };
}

export class ImageTasks implements TaskActions {
	constructor(
		private readonly app: App,
		private readonly getSettings: () => ImageTransferSettings,
		private readonly runner: BatchRunner,
		private readonly progress: StatusBarProgress,
		/** 写盘（设置面板之外改设置的地方，比如菜单管理面板，得自己存） */
		private readonly saveSettings: () => Promise<void>,
		/** 本插件 ID：命令来源分组时识别本插件 */
		private readonly ownPluginId: string = 'note-tidy'
	) {}

	/**
	 * 「转换格式」这一步这一次要用的东西：目标格式 + 质量（转码用插件自带的编码器，
	 * 见 `image/convert.ts`）。目标格式识别不出来时返回 `null`，调用方按"这一步不做"处理。
	 */
	private readConversion(): ConversionReady | null {
		const plan = resolveConvertPlan(this.getSettings());
		return plan ? { plan, label: formatLabel(plan.format) } : null;
	}

	// ------------------------------------------------------------------ 外部图片转换

	/** 转换当前笔记里的外部图片（命令面板入口） */
	async transferCurrentNote(file: TFile | null): Promise<void> {
		await this.runner.run(
			{
				label: '导入外部图片',
				files: file ? [file] : [],
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				if (!file) return '请先打开一篇笔记。';
				const updated = await transferExternalImages(this.app, this.getSettings(), file);
				if (updated) {
					ctx.progress.finish('导入完成');
					return '外部图片已导入。';
				}
				ctx.progress.clear();
				return '没有需要导入的外部图片。';
			}
		);
	}

	/** 转换整个仓库的外部图片（命令面板入口） */
	async transferEntireVault(): Promise<void> {
		const files = this.app.vault.getMarkdownFiles();
		const reservedPaths = new Map<string, string>();
		const reservedBasenames = buildVaultBasenameMap(this.app);

		await this.runner.run(
			{
				label: '导入外部图片',
				files,
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				const settings = this.getSettings();
				let processedCount = 0;
				for (let i = 0; i < files.length; i++) {
					const f = files[i];
					if (!f) continue;
					const updated = await transferExternalImages(this.app, settings, f, reservedPaths, reservedBasenames);
					if (updated) processedCount++;
					ctx.progress.step(i + 1);
				}
				ctx.progress.finish('导入完成');
				return `整个仓库共更新 ${processedCount} 篇笔记。`;
			}
		);
	}

	/** 导入外部图片（右键菜单入口） */
	async transferExternal(files: TFile[], where: string): Promise<void> {
		const settings = this.getSettings();
		const reservedPaths = new Map<string, string>();
		const reservedBasenames = buildVaultBasenameMap(this.app);
		await this.runPerFile(
			'导入外部图片',
			files,
			async (file) => (await transferExternalImages(this.app, settings, file, reservedPaths, reservedBasenames)) ? 1 : 0,
			(count) => `${where}共更新 ${count} 篇笔记。`
		);
	}

	// ------------------------------------------------------------------ 重命名

	/**
	 * 重命名乱码图片（命令面板与右键菜单共用）。
	 *
	 * 全库预扫描文件名 + 批次内预留，保证重命名出来的名字在仓库里唯一；
	 * 收尾统一修正链接格式（重命名由 Obsidian 原生接口改写引用，这里只做格式归一）。
	 */
	async renameGarbled(files: TFile[], where: string): Promise<void> {
		const settings = this.getSettings();
		const reservedPaths = new Map<string, string>();
		const reservedBasenames = buildVaultBasenameMap(this.app);
		await this.runPerFile(
			'乱码图片扫描',
			files,
			(file, ctx) => renameGarbledImages(this.app, settings, file, ctx.index, reservedPaths, reservedBasenames),
			(count) => `${where}共重命名 ${count} 张乱码图片。`,
			async () => { await fixImageLinkFormats(this.app, settings); }
		);
	}

	/**
	 * 整库重命名（命令面板入口）：先统计数量并让用户确识别，再逐篇重命名。
	 * @param force 为 true 时连已符合预设格式的图片也重命名
	 */
	async renameEntireVaultToPreset(force: boolean): Promise<void> {
		try {
			const files = this.app.vault.getMarkdownFiles();
			const settings = this.getSettings();
			const totalCount = await this.countAll(files, force);

			if (totalCount === 0) {
				await fixImageLinkFormats(this.app, settings);
				new Notice('没有需要重命名的图片。');
				return;
			}

			new ConfirmRenameModal(this.app, totalCount, async () => {
				const reservedPaths = new Map<string, string>();
				const reservedBasenames = buildVaultBasenameMap(this.app);
				const processedFiles = new Set<string>();
				await this.runPerFile(
					force ? '图片重命名（强制）' : '图片重命名',
					files,
					(file, ctx) => renameImagesToPreset(
						this.app, settings, file, ctx.index,
						reservedPaths, reservedBasenames, force, undefined, processedFiles
					),
					(count) => `整个仓库共重命名 ${count} 张图片。`,
					async () => { await fixImageLinkFormats(this.app, settings); }
				);
			}).open();
		} catch (e) {
			this.progress.clear();
			console.error(e);
			new Notice('处理失败，请打开开发者控制台查看错误信息。');
		}
	}

	/** 重命名一批笔记里的图片（右键菜单入口，先确认再执行） */
	async renameToPreset(files: TFile[], where: string, force: boolean): Promise<void> {
		const settings = this.getSettings();
		const total = await this.countAll(files, force);

		if (total === 0) {
			await fixImageLinkFormats(this.app, settings);
			new Notice(`${where}没有需要重命名的图片。`);
			return;
		}

		new ConfirmRenameModal(this.app, total, async () => {
			const reservedPaths = new Map<string, string>();
			const reservedBasenames = buildVaultBasenameMap(this.app);
			const processedFiles = new Set<string>();
			await this.runPerFile(
				force ? '图片重命名（强制）' : '图片重命名',
				files,
				(file, ctx) => renameImagesToPreset(
					this.app, settings, file, ctx.index,
					reservedPaths, reservedBasenames, force, undefined, processedFiles
				),
				(count) => `${where}共重命名 ${count} 张图片。`,
				async () => { await fixImageLinkFormats(this.app, settings); }
			);
		}).open();
	}

	/** 统计一批笔记里待重命名的图片数（只读，不改内容） */
	private async countAll(files: TFile[], force: boolean): Promise<number> {
		const settings = this.getSettings();
		const index = buildBasenameIndex(this.app);
		let total = 0;
		for (const file of files) {
			total += await countImages(this.app, file, index, settings, force);
		}
		return total;
	}

	// ------------------------------------------------------------------ 图片格式转换

	/**
	 * 把全库"不是目标格式"的图片转换为目标格式（命令面板入口）。
	 *
	 * 需要有这一项：仓库里早年累积的 png/jpg 得统一成 webp（省空间、Obsidian 原生支持），
	 * 一张一张手动转不现实。转码用插件自带的编码器（`image/convert.ts`），不依赖别的插件。
	 *
	 * 想先在一篇笔记上试，用 `convertNoteImages`（范围小、看得清效果）。
	 */
	async convertEntireVault(): Promise<void> {
		const ready = await this.prepareConversion();
		if (!ready) return;

		const targets = await selectPendingImages(this.app, this.app.vault.getFiles(), ready.plan);
		if (targets.length === 0) {
			new Notice(`所有图片都已是 ${ready.label} 格式或已优化过。`);
			return;
		}

		new ConfirmRenameModal(this.app, targets.length, async () => {
			await this.runConversion(targets, ready);
		}, {
			title: '确认转换图片格式',
			message: `发现 ${targets.length} 张图片需要转换为 ${ready.label} 格式或优化大小，确认处理？`,
			warning: CONVERT_WARNING,
			confirmLabel: '确认转换',
		}).open();
	}

	/**
	 * 转换**当前笔记里引用的**图片（命令面板入口）：想先在一篇笔记上看看效果时用它。
	 *
	 * 只处理笔记里 `![[…]]` 嵌入的图片（与重命名 / 整理图片位置同一套解析），
	 * 同名有歧义的一律跳过 —— 宁可少转一张，也不去改错文件。
	 */
	async convertNoteImages(file: TFile | null): Promise<void> {
		if (!file) {
			new Notice('请先打开一篇笔记。');
			return;
		}

		const ready = await this.prepareConversion();
		if (!ready) return;

		const index = buildBasenameIndex(this.app);
		const linked = await collectLinkedImageFiles(this.app, file, index);
		const targets = await selectPendingImages(this.app, linked, ready.plan);
		if (targets.length === 0) {
			new Notice('这篇笔记里没有需要转换或优化的图片。');
			return;
		}

		new ConfirmRenameModal(this.app, targets.length, async () => {
			await this.runConversion(targets, ready);
		}, {
			title: '确认转换图片格式',
			message: `这篇笔记里有 ${targets.length} 张图片需要转换为 ${ready.label} 格式或优化大小，确认处理？`,
			warning: CONVERT_WARNING,
			confirmLabel: '确认转换',
		}).open();
	}

	/**
	 * 转换前的统一准备：算一次转换计划（目标格式 + 质量），pngquant 那一档顺带确认"找得到它"。
	 *
	 * 两件事都**只提示、什么都不做**（返回 `null`）：
	 *
	 * - 目标格式识别不出来（手改坏了 data.json）：宁可这一次不转，也不猜一个格式去重写用户的图片；
	 * - 目标格式是 pngquant、系统里又找不到它：转 PNG 全靠这个外部程序，找不到就先把话说清楚，
	 *   而不是让几十张图一张一张"跳过"完再报个含糊的数字。
	 */
	private async prepareConversion(): Promise<ConversionReady | null> {
		const ready = this.readConversion();
		if (!ready) {
			new Notice('请先在设置中选择图片目标格式。');
			return null;
		}
		if (!(await this.pngquantReady(ready.plan))) {
			new Notice(PNGQUANT_MISSING_MESSAGE);
			return null;
		}
		return ready;
	}

	/**
	 * pngquant 那一档能不能执行：探测一次（`--version` 有回话就算找到）。
	 *
	 * 别的目标格式直接算通过 —— 只有这一档要靠外部程序。
	 */
	private async pngquantReady(plan: ConvertPlan): Promise<boolean> {
		if (plan.format !== 'PNGQUANT') return true;
		const found = await probePngquant(plan.pngquant?.path ?? '');
		if (found) return true;
		console.warn(` 没找到 pngquant（当前设置：${plan.pngquant?.path || '留空＝按系统 PATH 找'}）`);
		return false;
	}

	/**
	 * 逐张转换并汇报（当前笔记 / 全库共用）。
	 *
	 * 顺序是 **转码 → 改名（换扩展名）→ 写回内容**，改名使用 Obsidian 原生的
	 * `fileManager.renameFile`，全库链接（wikilink / Markdown / canvas）自动跟着更新。
	 * 单张出错不拖垮整批；一次只转一张（编码器是浏览器自己的 canvas，不需要抢时间）。
	 */
	private async runConversion(
		targets: TFile[],
		ready: ConversionReady
	): Promise<void> {
		const { plan, label } = ready;
		await this.runner.run(
			{
				label: `转换为 ${label}`,
				files: targets,
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				let converted = 0;
				let kept = 0;
				let skipped = 0;
				let failed = 0;

				for (let i = 0; i < targets.length; i++) {
					const file = targets[i];
					if (file) {
						try {
							const outcome = await optimizeVaultImage(this.app, file, plan);
							if (outcome) {
								if (outcome.kept) kept++;
								else converted++;
							} else {
								skipped++;
							}
						} catch (e) {
							// 单张出错不拖垮整批：继续执行，最后一起汇报
							failed++;
							console.error(` [ImageTransfer] 转换失败：${file.path}`, e);
						}
					}
					ctx.progress.step(i + 1);
				}

				if (converted > 0) {
					ctx.progress.finish('转换完成');
					let message = `已把 ${converted} 张图片转换为 ${label} 格式。`;
					if (kept > 0) {
						message += `另有 ${kept} 张图片压缩收益不足 ${SAME_FORMAT_MIN_SAVING_PERCENT}%，保留原图。`;
					}
					if (skipped > 0) message += `另有 ${skipped} 张图片未转换（动图、无法解码、文件名重复或已优化过），保留原样。`;
					if (failed > 0) message += ` 有 ${failed} 张图片转换失败，详情见开发者控制台。`;
					return message;
				}
				ctx.progress.clear();
				if (failed > 0) {
					return `没有图片转换成功，有 ${failed} 张图片转换失败，详情见开发者控制台。`;
				}
				if (kept > 0) {
					return `没有需要转换格式的图片；已检查 ${kept} 张图片，压缩收益不足 ${SAME_FORMAT_MIN_SAVING_PERCENT}%，保留原图。`;
				}
				return `没有需要转换格式的图片（可能已优化过、是动图、无法解码或文件名重复）。`;
			}
		);
	}

	// ------------------------------------------------------------------ 整理图片（转换 + 合并 + 清理）

	/**
	 * 整理图片：**转换图片格式** + **合并重复图片**（内容完全相同、又在同一个文件夹里）
	 * + **清理未引用的图片**。
	 *
	 * 三件事都属于整理仓库中的图片，所以合成一个任务，三个入口共用：
	 * 命令面板（`tidy-images`）、文件 / 文件夹右键的「图片功能」二级栏、左侧栏的一键图标。
	 *
	 * 合并限定在同一个文件夹的原因：同目录中的重复文件通常是同一张图片被保存了两次；
	 * 跨目录的相同图片是本插件「整理图片位置」有意为每篇笔记复制的副本
	 * （笔记移动后仍自带图片），删除会破坏这一设计。详见 `image/dedupe.ts`。
	 *
	 * 四步的顺序不能调整，理由逐条写在下面 ① ② ③ ④ 中。
	 *
	 * @param confirm 是否先弹确认框。命令面板与右键菜单入口需要（`true`，默认）；
	 *   左侧栏图标是一键整理，直接执行（`false`）
	 */
	async tidyImages(confirm = true): Promise<void> {
		const settings = this.getSettings();
		const images = this.app.vault.getFiles().filter(file => isManagedImageExtension(file.extension));
		const docs: Array<{ file: TFile; text: string }> = [];
		const counts = new Map<string, number>();

		if (images.length >= 2) {
			// 引用计数：所有笔记 + canvas 各读一遍、一次统计完 —— "留哪张"看的就是它
			const canvases = this.app.vault.getFiles().filter(file => file.extension === 'canvas');
			for (const doc of [...this.app.vault.getMarkdownFiles(), ...canvases]) {
				let text: string;
				try {
					text = await this.app.vault.read(doc);
				} catch (err) {
					console.error(` 读取失败，跳过这篇的引用统计：${doc.path}`, err);
					continue;
				}
				docs.push({ file: doc, text });
				for (const name of collectImageTargets(text)) {
					counts.set(name, (counts.get(name) ?? 0) + 1);
				}
			}
		}

		// 先按 目录 + 字节数 粗分组（不读盘），再逐组读字节确认"内容真的相同"
		const entries: ImageEntry[] = images.map(file => ({
			path: file.path,
			name: file.name,
			folder: file.parent?.path ?? '',
			size: file.stat.size,
		}));
		const plans: Array<{ keeper: ImageEntry; drops: ImageEntry[] }> = [];
		for (const bucket of groupByFolderAndSize(entries)) {
			const identical = await findIdenticalGroups(bucket, async path => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) throw new Error(`找不到 ${path}`);
				return this.app.vault.readBinary(file);
			});
			for (const group of identical) {
				if (group.length < 2) continue;
				const keeper = chooseKeeper(group, name => counts.get(name.toLowerCase()) ?? 0);
				plans.push({ keeper, drops: group.filter(entry => entry.path !== keeper.path) });
			}
		}

		const drops = plans.flatMap(plan => plan.drops);
		// 真正要删除的文件（同时取得 TFile：批量外壳与删除都需要它）
		const dropFiles: TFile[] = drops
			.map(entry => this.app.vault.getAbstractFileByPath(entry.path))
			.filter((file): file is TFile => file instanceof TFile);
		const megabytes = dropFiles.reduce((sum, file) => sum + file.stat.size, 0) / (1024 * 1024);

		// 格式转换这一部分的准备：开关关闭、目标格式读不出来、pngquant 找不到时整步跳过，
		// 其余两步照常（整理图片不能因为一个设置或一个外部程序就什么都不做）。
		// 待转清单要先排除马上会被合并掉的重复图片：这些图片在第 ② 步就移入回收站，
		// 再读取只会得到一次失败，影响结果中的数字。
		const dropPaths = new Set(dropFiles.map(file => file.path));
		let ready = settings.tidyConvertFormat === false ? null : this.readConversion();
		let convertHint = '';
		if (!ready) {
			if (settings.tidyConvertFormat !== false) convertHint = '读不出图片格式转换的目标格式，跳过格式转换';
		} else if (!(await this.pngquantReady(ready.plan))) {
			ready = null;
			convertHint = '未找到 pngquant，跳过格式转换（请安装 pngquant，或在设置中填写路径）';
		}
		const convertTargets = ready
			? (await selectPendingImages(this.app, images, ready.plan)).filter(file => !dropPaths.has(file.path))
			: [];

		const run = async (): Promise<void> => {
			await this.runner.run(
				{
					label: '整理图片',
					// 进度总量 = 要合并的 + 要转换的（两件事都是实打实要执行的动作）
					files: [...dropFiles, ...convertTargets],
					failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
				},
				async (ctx) => {
					// ① 先把引用改写到留下的那张 —— 顺序反了就会留下断链
					let touchedNotes = 0;
					for (const doc of docs) {
						let updated = doc.text;
						for (const plan of plans) {
							for (const drop of plan.drops) {
								updated = rewriteImageReferences(updated, drop.name, plan.keeper.name);
							}
						}
						if (updated === doc.text) continue;
						await this.app.vault.modify(doc.file, updated);
						touchedNotes++;
					}

					// ② 多余的重复图片移入回收站（使用用户设置的删除方式）
					let removed = 0;
					for (let i = 0; i < dropFiles.length; i++) {
						const file = dropFiles[i];
						if (file) {
							try {
								await this.app.fileManager.trashFile(file);
								removed++;
							} catch (err) {
								console.error(` [ImageTransfer] 合并失败：${file.path}`, err);
							}
						}
						ctx.progress.step(i + 1);
					}
					let step = dropFiles.length;

					// ③ 格式转换：还不是目标格式的图片转换成目标格式（插件自带的编码器，逐张处理）。
					// 排在 ② 之后：已被合并掉的重复图片不必再转换；
					// 改名使用 Obsidian 原生的 fileManager.renameFile，整个仓库的链接（wikilink /
					// Markdown / canvas）自动更新，与两条转换命令使用同一套做法。
					let converted = 0;
					let convertKept = 0;
					let convertSkipped = 0;
					let convertFailed = 0;
					if (ready) {
						for (const file of convertTargets) {
							try {
								const outcome = await optimizeVaultImage(this.app, file, ready.plan);
								if (outcome) {
									if (outcome.kept) convertKept++;
									else converted++;
								} else {
									convertSkipped++;
								}
							} catch (err) {
								// 单张出错不拖垮整批：继续执行，最后一起汇报
								convertFailed++;
								console.error(` [ImageTransfer] 转换失败：${file.path}`, err);
							}
							ctx.progress.step(++step);
						}
					}

					// ④ 清理未引用的图片（自行实现，不依赖 Clear Unused Images）。
					// 排在最后：前面两步刚删除多余的重复图片，此时清理最彻底
					const cleared = settings.autoClearUnusedImages === false
						? 0
						: await this.clearUnusedImages();

					// 结果按实际发生的操作汇报
					const parts: string[] = [];
					if (removed > 0) {
						let merged = `合并 ${removed} 张重复图片（${plans.length} 组`;
						if (touchedNotes > 0) merged += `，改写 ${touchedNotes} 篇笔记的引用`;
						parts.push(`${merged}）`);
					}
					if (converted > 0) parts.push(`把 ${converted} 张图片转换为 ${ready?.label ?? ''} 格式`);
					if (cleared > 0) parts.push(`清理 ${cleared} 张未引用的图片`);

					if (parts.length === 0) {
						ctx.progress.clear();
						if (convertKept > 0) {
							return `没有需要整理的图片（已检查 ${convertKept} 张图片，压缩收益不足 ${SAME_FORMAT_MIN_SAVING_PERCENT}%，保留原图）。`;
						}
						if (convertSkipped > 0) {
							return `没有需要整理的图片（有 ${convertSkipped} 张图片未处理：动图、无法解码、文件名重复或已优化过）。`;
						}
						return `没有需要整理的图片（没有内容相同的重复图片，也没有需要转换或优化的图片${convertHint ? `；${convertHint}` : ''}）。`;
					}

					if (removed > 0 || converted > 0) ctx.progress.finish('整理完成');
					else ctx.progress.clear();

					let message = `已整理：${parts.join('；')}。`;
					if (convertKept > 0) {
						message += `另有 ${convertKept} 张图片压缩收益不足 ${SAME_FORMAT_MIN_SAVING_PERCENT}%，保留原图。`;
					}
					if (convertSkipped > 0) {
						message += `另有 ${convertSkipped} 张图片未转换（动图、无法解码、文件名重复或已优化过），保留原样。`;
					}
					if (convertFailed > 0) message += ` 有 ${convertFailed} 张图片转换失败，详情见开发者控制台。`;
					if (convertHint) message += `（${convertHint}）`;
					return message;
				}
			);
		};

		if (!confirm) {
			await run();
			return;
		}

		const planLines: string[] = [];
		if (dropFiles.length > 0) {
			planLines.push(`发现 ${plans.length} 组内容相同的图片（同一文件夹内），将合并 ${dropFiles.length} 张，预计释放约 ${megabytes.toFixed(1)} MB。`);
		} else {
			planLines.push('没有发现内容相同的重复图片。');
		}
		if (convertTargets.length > 0) {
			planLines.push(`另有 ${convertTargets.length} 张图片需要转换为 ${ready?.label ?? ''} 格式或优化大小，将一并处理。`);
		}
		if (dropFiles.length === 0 && convertTargets.length === 0) {
			planLines.push('整理仍会执行一次「清理未引用的图片」。');
		}

		new ConfirmRenameModal(this.app, dropFiles.length + convertTargets.length, run, {
			title: '确认整理图片',
			message: planLines.join(''),
			warning: '合并的是内容相同的重复图片（移入回收站），链接会改写到保留的图片。',
			confirmLabel: '确认整理',
		}).open();
	}

	// ------------------------------------------------------------------ 本机导入接口

	/**
	 * 本机 HTTP 接口的批量导入：读取本机图片文件，按当前设置导入附件夹（命名、转码、优化标记、
	 * 全库重名检查与粘贴图片走同一条 `importImageBytes` 管线），可选把指定笔记里的源路径 /
	 * 旧附件链接替换成最终的 `![[新名字|默认尺寸]]`。
	 *
	 * 单张读取或写入失败只记在该项结果里（`action: 'failed'`），其余图片照常处理。
	 */
	async importLocalImages(request: LocalImportRequest): Promise<LocalImportResponse> {
		const settings = this.getSettings();
		const noteFile = this.findImportNote(request.note);
		if (!noteFile) {
			return {
				ok: false,
				error: '找不到指定笔记；请提供仓库内的 note 路径，或先打开一篇笔记。',
				results: [],
			};
		}
		const folder = await getTargetAttachmentFolder(this.app, settings, noteFile);
		const outcomes = await importLocalPaths(this.app, settings, folder, request.paths);
		const results: LocalImportItemResult[] = [];
		const mappings: LocalImportMapping[] = [];

		for (const outcome of outcomes) {
			if (!outcome.imported) {
				results.push({
					source: outcome.source,
					attachment: null,
					link: null,
					action: 'failed',
					...(outcome.error ? { error: outcome.error } : {}),
				});
				continue;
			}
			const link = defaultImageLink(outcome.imported.name, settings);
			results.push({
				source: outcome.source,
				attachment: outcome.imported.name,
				link,
				action: 'imported',
			});
			mappings.push({
				source: outcome.source,
				oldName: sourceBaseName(outcome.source),
				attachment: outcome.imported.name,
				link,
			});
		}

		const response: LocalImportResponse = { ok: true, results };
		if (request.note && request.note.trim() !== '') {
			response.note = await this.rewriteImportNote(noteFile, mappings);
		}
		return response;
	}

	/** 本机接口的「整理图片」：等价于整理图片命令，不弹确认框；批量任务已被占用时返回失败。 */
	async localTidyImages(): Promise<LocalTidyResponse> {
		if (this.runner.isBusy) return { ok: false, error: '已有任务在执行，请稍后再试。' };
		await this.tidyImages(false);
		return { ok: true };
	}

	/** 请求对应的仓库内笔记：按路径找（省略 `.md` 时补上）；没带 note 时用当前打开的笔记 */
	private findImportNote(notePath?: string): TFile | null {
		if (typeof notePath === 'string' && notePath.trim() !== '') {
			const clean = notePath.trim().replace(/^\/+/, '');
			const direct = this.app.vault.getAbstractFileByPath(clean);
			if (direct instanceof TFile) return direct;
			if (!clean.toLowerCase().endsWith('.md')) {
				const withExt = this.app.vault.getAbstractFileByPath(`${clean}.md`);
				if (withExt instanceof TFile) return withExt;
			}
			return null;
		}
		const active = this.app.workspace?.getActiveFile?.() ?? null;
		return active instanceof TFile ? active : null;
	}

	/** 把这次导入的源路径与旧链接替换进指定笔记；写入失败只在结果里记录原因 */
	private async rewriteImportNote(
		noteFile: TFile,
		mappings: LocalImportMapping[]
	): Promise<LocalNoteRewriteResult> {
		let replaced = 0;
		try {
			await this.app.vault.process(noteFile, (content) => {
				const rewritten = rewriteNoteImageLinks(content, mappings);
				replaced = rewritten.replaced;
				return rewritten.content;
			});
			return { path: noteFile.path, updated: replaced > 0, replaced };
		} catch (err) {
			return {
				path: noteFile.path,
				updated: false,
				replaced: 0,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}

	/**
	 * 清理判定要用的材料：每篇笔记 / canvas 的正文，以及把"带路径的引用"解析成仓库文件的函数。
	 *
	 * 有一篇读不出来就返回 null：那一篇可能引用了一切，宁可整步不做。
	 * 解析使用 `resolveImageLink`（与改名、整理图片位置同一套），结果与 Obsidian 显示的一致。
	 */
	private async collectReferenceDocuments(): Promise<{
		documents: ReferenceDocument[];
		resolve: ImageLinkResolver;
	} | null> {
		const notes = this.app.vault.getFiles().filter(file => file.extension === 'md' || file.extension === 'canvas');
		const documents: ReferenceDocument[] = [];
		for (const doc of notes) {
			try {
				documents.push({ path: doc.path, text: await this.app.vault.read(doc) });
			} catch (err) {
				console.error(` 读不出 ${doc.path}，这一次不清理未引用的图片`, err);
				return null;
			}
		}
		const index = buildBasenameIndex(this.app);
		return {
			documents,
			resolve: (link, sourcePath) => resolveImageLink(this.app, sourcePath, link, index).file?.path ?? null,
		};
	}

	/**
	 * 清理**未引用的图片**（自行实现，不依赖 Clear Unused Images）。
	 *
	 * 判定与保守处理见 `image/unused.ts` 的文件头：只清理图片、只识别笔记与 canvas 中的引用、
	 * 带路径的引用只保护它指向的文件、使用回收站。单张无法删除时只记录日志，不中断整批。
	 *
	 * @returns 移入回收站的张数
	 */
	async clearUnusedImages(): Promise<number> {
		const images = this.app.vault.getFiles().filter(file => isImageFileName(file.name));
		if (images.length === 0) return 0;

		const references = await this.collectReferenceDocuments();
		if (!references) return 0;

		const unused = selectUnusedImages(images, references.documents, references.resolve);
		let removed = 0;
		for (const file of unused) {
			try {
				await this.app.fileManager.trashFile(file);
				removed++;
			} catch (err) {
				console.error(` 清理 ${file.path} 失败（不影响其它图片）`, err);
			}
		}
		return removed;
	}

	/**
	 * 「清理未引用的图片」命令：先让用户确识别，再执行（删除是破坏性操作）。
	 *
	 * 与「整理图片」中的清理步骤是同一个实现（`clearUnusedImages`），只是多一道确认。
	 */
	async clearUnusedImagesWithConfirm(): Promise<void> {
		const images = this.app.vault.getFiles().filter(file => isImageFileName(file.name));
		const references = await this.collectReferenceDocuments();
		if (!references) {
			new Notice('有笔记读取失败，本次未清理图片。');
			return;
		}

		const unused = selectUnusedImages(images, references.documents, references.resolve);
		if (unused.length === 0) {
			new Notice('没有可清理的图片。');
			return;
		}

		new ConfirmRenameModal(this.app, unused.length, async () => {
			await this.runner.run(
				{
					label: '清理未引用的图片',
					files: unused,
					failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
				},
				async (ctx) => {
					let removed = 0;
					for (let i = 0; i < unused.length; i++) {
						const file = unused[i];
						if (file) {
							try {
								await this.app.fileManager.trashFile(file);
								removed++;
							} catch (err) {
								console.error(` 清理 ${file.path} 失败（不影响其他图片）`, err);
							}
						}
						ctx.progress.step(i + 1);
					}
					if (removed === 0) {
						ctx.progress.clear();
						return '没有清理任何图片。';
					}
					ctx.progress.finish('清理完成');
					return `已将 ${removed} 张未引用的图片移到回收站（只处理图片，引用范围包括笔记与 canvas）。`;
				}
			);
		}, {
			title: '确认清理未引用的图片',
			message: `发现 ${unused.length} 张图片未被任何笔记或 canvas 引用，确认清理？`,
			warning: '图片将移入回收站，可恢复。',
			confirmLabel: '确认清理',
		}).open();
	}

	// ------------------------------------------------------------------ 图片位置与大小

	/**
	 * 整理图片位置：把引用其他位置图片的链接，改为指向笔记自己附件文件夹中的图片。
	 *
	 * 解决复制粘贴笔记后的典型问题：本地附件文件夹中没有这张图片，链接仍指向原文件夹，
	 * 原图被移动、重命名或删除后，笔记中的图片就会失效。
	 *
	 * 其他笔记仍在使用的图片**复制**一份过来（源文件保留，那篇笔记不受影响）；只有本笔记使用的图片
	 * 直接**移入**：只复制的话，旧附件文件夹会剩下一份无人管理的重复图片，而「清理未引用的图片」
	 * 按文件名判定引用（同名副本无法清理）。判定见 `countDocumentUsages`。
	 */
	async organizeImages(files: TFile[], where: string): Promise<void> {
		const settings = this.getSettings();
		await this.runner.run(
			{
				label: '整理图片位置',
				files,
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
				needsIndex: true,
			},
			async (ctx) => {
				let touched = 0;
				let copied = 0;
				let moved = 0;
				let relinked = 0;
				let skipped = 0;
				const reasons: string[] = [];

				// 判断图片是否仍被其他文档使用：扫描整个仓库的文档并按文档去重。
				// **第一次真正需要移入图片时才扫描**（没有需要移动的图片就不读取多余文档）；读取不完整时
				// 一律按「其他文档仍在使用」处理（返回一个大数，只复制），并在结果中说明。
				let usageTable: Promise<DocumentUsage> | null = null;
				let scanFailed = false;
				const countUsages = async (name: string): Promise<number> => {
					usageTable ??= countDocumentUsages(this.app);
					const table = await usageTable;
					if (!table.complete) {
						scanFailed = true;
						return Number.MAX_SAFE_INTEGER;
					}
					return table.count(name);
				};

				for (let i = 0; i < files.length; i++) {
					const file = files[i];
					if (file) {
						const result = await organizeNoteImages(this.app, settings, file, ctx.index, { countUsages });
						copied += result.copied;
						moved += result.moved;
						relinked += result.relinked;
						skipped += result.skipped;
						for (const reason of result.reasons) {
							if (!reasons.includes(reason)) reasons.push(reason);
						}
						if (result.changed) {
							await this.app.vault.modify(file, result.content);
							touched++;
						}
					}
					ctx.progress.step(i + 1);
				}

				let finalMsg: string;
				if (touched > 0) {
					ctx.progress.finish('整理完成');
					const parts = [`${where}共整理 ${touched} 篇笔记`];
					if (moved > 0) parts.push(`移入 ${moved} 张`);
					if (copied > 0) parts.push(`复制 ${copied} 张`);
					if (relinked > 0) parts.push(`改写 ${relinked} 处链接`);
					if (skipped > 0) parts.push(`跳过 ${skipped} 处`);
					finalMsg = parts.join('，') + '。';
					if (scanFailed) {
						finalMsg += '（有笔记读取失败，本次只复制、不移入。无法读取时不能确认图片是否被其他笔记引用。）';
					}
				} else {
					ctx.progress.clear();
					finalMsg = '没有需要整理的图片位置。';
				}
				if (skipped > 0 && reasons.length > 0) {
					finalMsg += `（${reasons.join('；')}）`;
				}
				return finalMsg;
			}
		);
	}

	/**
	 * 按指定尺寸改写笔记中的图片链接。
	 * 只写真正发生变化的文件 —— 尺寸已经正确的笔记完全不碰，避免无谓的保存与同步。
	 */
	async setImageSize(files: TFile[], options: ImageSizeOptions, scopeLabel: string): Promise<void> {
		await this.runner.run(
			{
				label: '设置图片大小',
				files,
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				let changedFiles = 0;
				let changedLinks = 0;

				for (let i = 0; i < files.length; i++) {
					const file = files[i];
					if (file) {
						const content = await this.app.vault.read(file);
						const result = applyImageSize(content, options);
						if (result.changed > 0 && result.content !== content) {
							await this.app.vault.modify(file, result.content);
							changedFiles++;
							changedLinks += result.changed;
						}
					}
					ctx.progress.step(i + 1);
				}

				if (changedLinks > 0) {
					ctx.progress.finish('尺寸设置完成');
					return `${scopeLabel}共修改 ${changedLinks} 处图片尺寸（${changedFiles} 篇笔记）。`;
				}
				ctx.progress.clear();
				return '没有需要修改的图片尺寸。';
			}
		);
	}

	/**
	 * 快速设置图片大小：**直接用设置里的默认宽度 / 高度 / 覆盖开关**，不弹窗。
	 *
	 * 弹窗这条入口（`openImageSize`）适合"这次想换个尺寸"，这条适合"平时那套参数再来一遍"。
	 * 参数不合法（比如宽度填了字母）时不出手，只提示 —— 免得把一批链接改坏。
	 */
	async quickSetImageSize(file: TFile): Promise<void> {
		const settings = this.getSettings();
		const invalid = validateImageSize(settings.imageSizeWidth, settings.imageSizeHeight);
		if (invalid !== null) {
			new Notice('默认尺寸无效，请修改宽度或高度。');
			return;
		}
		await this.setImageSize(
			[file],
			{
				width: settings.imageSizeWidth,
				height: settings.imageSizeHeight,
				overwriteExisting: settings.imageSizeOverwrite,
			},
			'当前笔记'
		);
	}

	/** 打开图片大小设置弹窗 */
	openImageSize(files: TFile[], scopeLabel: string): void {
		if (files.length === 0) {
			new Notice('没有可处理的笔记。');
			return;
		}

		const settings = this.getSettings();
		new ImageSizeModal(this.app, {
			scopeLabel,
			files,
			read: (file) => this.app.vault.read(file),
			initialWidth: settings.imageSizeWidth,
			initialHeight: settings.imageSizeHeight,
			initialOverwrite: settings.imageSizeOverwrite,
			onConfirm: (options) => this.setImageSize(files, options, scopeLabel),
		}).open();
	}

	// ------------------------------------------------------------------ 复制图片

	/**
	 * 把图片复制进系统剪贴板（命令面板、右键菜单与 Ctrl+C 三处共用）。
	 *
	 * 两种结果：
	 * - **纯图片**（选区里没别的文字）：写文件拖放列表（+ 单张时的位图），文件夹里能粘出文件；
	 * - **图文混排**（选区里既有文字又有图片）：只写 HTML 与纯文本，粘贴到 QQ / 微信 后是
	 *   "文字 + 图片"。这时**不放位图**（有位图微信就不解析 HTML 了）、**也不放文件列表**
	 *   （有文件列表 QQ 就只当图片上传，文字不会出现 —— 用户实测过）。构造方法见 `rich-copy.ts`。
	 *
	 * 与其它任务不同，这个不需要批量外壳：它不动仓库、只执行一条系统命令，
	 * 结果一句话就能说完（复制了几张、能不能粘）。**解析不出来的直接说清楚为什么**，
	 * 因为"点了没反应"比"提示没找到"更让人摸不着头脑。
	 */
	async copyImages(file: TFile, refs: ImageRef[], selection: CopySelection | null = null): Promise<void> {
		if (refs.length === 0) {
			new Notice('没有找到可复制的图片。');
			return;
		}

		const plan = await resolveImagePlan(this.app, file.path, refs);
		const images = plan.images;
		if (images.length === 0) {
			new Notice(plan.unresolved > 0 ? `引用的 ${plan.unresolved} 张图片文件均未找到。` : '没有找到图片文件。');
			return;
		}

		const rich = await buildRichContent(selection, images);

		try {
			// 纯图片且只有一张时顺带放一份位图，QQ / Word 这类只支持图片的程序也能直接粘贴图片
			const bitmapPath = rich === null && images.length === 1 ? images[0]?.path ?? null : null;
			await copyImageFiles(images.map(image => image.path), bitmapPath, process.platform, rich);

			new Notice(describeCopyResult(plan, rich !== null), 3000);
		} catch (e) {
			console.error(' [Note Tidy] 复制图片失败：', e);
			new Notice('复制图片失败，请打开开发者控制台查看错误信息。');
		}
	}

	/**
	 * 打开右键菜单管理面板（图片 / 笔记 / 文件夹三个菜单）。
	 *
	 * 清单来自最近一次右键（menu-injector.ts 在记录右键上下文期间看到的项与来源），
	 * 面板里关掉的项写进隐藏名单，追加的命令写进命令清单，两者都在下次右键生效。
	 */
	openMenuManager(scope?: MenuScope): void {
		const settings = this.getSettings();
		const detected = {
			image: lastDetectedMenuEntries('image'),
			note: lastDetectedMenuEntries('note'),
			folder: lastDetectedMenuEntries('folder'),
		};
		const registry = createCommandRegistry(this.app, this.ownPluginId);
		const initialScope = scope
			?? MENU_SCOPES.find(item => detected[item].length > 0)
			?? 'image';
		new MenuManageModal(this.app, {
			detected,
			hidden: parseHiddenItems(settings.menuHiddenItems),
			ownItems: {
				copy: settings.imageMenuCopyItem !== false,
				quickSize: settings.imageMenuQuickSizeItem !== false,
				quickFix: settings.imageMenuQuickFixItem !== false,
				typesetSelection: settings.imageMenuTypesetItem !== false,
				pasteChat: settings.noteMenuPasteChatItem !== false,
				manage: settings.imageMenuManageItem !== false,
				imageSubmenu: settings.fileMenuImageSubmenu !== false,
				textSubmenu: settings.fileMenuTextSubmenu !== false,
			},
			addedCommands: parseAddedCommands(settings.menuAddedCommands),
			commands: registry.list(),
			pluginNames: registry.pluginNames,
			ownPluginId: this.ownPluginId,
			initialScope,
			save: async ({ hidden, ownItems, addedCommands }) => {
				settings.imageMenuCopyItem = ownItems.copy;
				settings.imageMenuQuickSizeItem = ownItems.quickSize;
				settings.imageMenuQuickFixItem = ownItems.quickFix;
				settings.imageMenuTypesetItem = ownItems.typesetSelection;
				settings.noteMenuPasteChatItem = ownItems.pasteChat;
				settings.imageMenuManageItem = ownItems.manage;
				settings.fileMenuImageSubmenu = ownItems.imageSubmenu;
				settings.fileMenuTextSubmenu = ownItems.textSubmenu;
				settings.menuHiddenItems = serializeHiddenItems(hidden);
				settings.menuAddedCommands = serializeAddedCommands(addedCommands);
				await this.saveSettings();
			},
		}).open();
	}

	// ------------------------------------------------------------------ 排版

	/**
	 * 修复排版：命令面板与右键菜单共用同一条路径。
	 * 流水线里的每一步都是纯函数且严格幂等，只有内容真正变化时才写回。
	 */
	async typeset(files: TFile[], where: string): Promise<void> {
		await this.runPerFile(
			'修复排版',
			files,
			async (file) => (await this.typesetOne(file)) ? 1 : 0,
			(count, processed, failed) =>
				`${where}共修复 ${count} 篇笔记的排版。` +
				`本次处理 ${processed} 篇${failed > 0 ? `（${failed} 篇出错）` : ''}；${this.describeLayoutSwitches()}`
		);
	}

	/**
	 * 快速修复聊天记录：**本文件内的外部图片导入仓库 + 整篇排版修一遍**，一次点完。
	 *
	 * 就是「转换当前笔记的外部图片」与「修复当前笔记的排版」两步连做 —— 从 QQ / 微信
	 * 复制出来的聊天记录，正文里是 `file:///D:\…` 这类外部图片、排版也乱七八糟，
	 * 用户要的是"一下就干净"，而不是分两次点两下。
	 *
	 * 两步**必须待在同一个批量壳里**：壳里有互斥锁，分两次调用第二次会被当成
	 * "已有任务在执行"挡掉。先导入外部图片再排版 —— 排版把聊天记录的图片挪到消息尾部，
	 * 导入的 `![[…]]` 也一并按规矩排好。
	 */
	async quickFixChatLog(file: TFile | null): Promise<void> {
		await this.runner.run(
			{
				label: '快速修复聊天记录',
				files: file ? [file] : [],
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				if (!file) return '请先打开一篇笔记。';

				// ① 外部路径的图片 → 导入仓库并换成内部链接
				const transferred = await transferExternalImages(this.app, this.getSettings(), file);
				// ② 文本排版（空格 / 缩进 / 聊天记录 / 标签 / 公式）
				const typeset = await this.typesetOne(file);

				if (!transferred && !typeset) {
					ctx.progress.clear();
					return '没有需要修复的内容。';
				}

				ctx.progress.finish('修复完成');
				const done: string[] = [];
				if (transferred) done.push('已导入外部图片');
				if (typeset) done.push('已修复排版');
				return `聊天记录已修复（${done.join('，')}）。${this.describeLayoutSwitches()}`;
			}
		);
	}

	/**
	 * 从 Bangumi 讨论页网址导入：抓网页 → 解析楼层 → 排版 → 插到当前光标。
	 *
	 * 只在用户点命令、填网址并确认之后联网（`requestUrl`），失败一律给提示，不静默。
	 * 结果用 `editor.replaceSelection` 插进当前文档，不写盘；撤销一次即可回退。
	 */
	async importBangumiTopic(): Promise<void> {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const file = view?.file ?? null;
		const editor = view?.editor ?? null;
		if (!file || !editor) {
			new Notice('请先打开一篇笔记。');
			return;
		}
		new BangumiImportModal(this.app, url => {
			void this.fetchAndInsertBangumi(url, editor, file);
		}).open();
	}

	/** 「从 Bangumi 网页导入」的实际动作：抓取 + 解析 + 排版 + 插到光标 */
	private async fetchAndInsertBangumi(url: string, editor: Editor, file: TFile): Promise<void> {
		const ref = parseBangumiUrl(url);
		if (!ref) {
			new Notice('只支持 bgm.tv 的小组或条目讨论页。');
			return;
		}

		new Notice('正在抓取讨论页…');
		const posts: BangumiPost[] = [];
		const seenPages = new Set<string>();
		const queue = [ref.url];
		let title = '';
		let pagesFetched = 0;
		let failed = false;
		const MAX_PAGES = 50;

		while (queue.length > 0 && pagesFetched < MAX_PAGES) {
			const pageUrl = queue.shift();
			if (!pageUrl || seenPages.has(pageUrl)) continue;
			seenPages.add(pageUrl);

			let response;
			try {
				response = await requestUrl({ url: pageUrl });
			} catch (error) {
				console.error(`[ImageTransfer] 抓取 Bangumi 讨论页失败：${pageUrl}`, error);
				if (pagesFetched === 0) {
					new Notice('抓取失败，请检查网络或代理。');
					return;
				}
				failed = true;
				break;
			}
			if (response.status !== 200) {
				if (pagesFetched === 0) {
					new Notice(`抓取失败：服务器返回 ${response.status}。`);
					return;
				}
				failed = true;
				break;
			}

			const page = parseBangumiPage(response.text);
			pagesFetched++;
			if (pagesFetched === 1 && page.posts.length === 0) {
				new Notice('没有识别到讨论楼层。');
				return;
			}
			if (!title) title = page.title;
			posts.push(...page.posts);
			for (const next of extractBangumiPageUrls(response.text, pageUrl)) {
				if (!seenPages.has(next) && !queue.includes(next)) queue.push(next);
			}
		}

		// 分页之间理论上不会重复；万一页面给了重复楼层（或翻页时重复渲染），按楼层号 + 正文去重
		const seenPosts = new Set<string>();
		const uniquePosts = posts.filter(post => {
			const key = `${post.floor}|${post.user}|${post.body.slice(0, 40)}`;
			if (seenPosts.has(key)) return false;
			seenPosts.add(key);
			return true;
		});
		if (uniquePosts.length === 0) {
			new Notice('没有识别到讨论楼层。');
			return;
		}

		const options = getBangumiOptions(this.getSettings());
		const settings = this.getSettings();
		let text = formatBangumiPosts(uniquePosts, options);
		if (settings.bangumiTitleMode === 'heading' && title) {
			text = `## ${title}\n\n${text}`;
		}
		// 网页里的静态图片导入仓库；GIF / 视频保持链接。命名 / 转格式复用 importImageBytes。
		let createdImages: TFile[] = [];
		if (settings.bangumiImageMode === 'import') {
			const remote = await transferRemoteImagesInText(
				this.app,
				settings,
				file,
				text,
				async imageUrl => {
					const response = await requestUrl({ url: imageUrl });
					if (response.status !== 200) {
						throw new Error(`HTTP ${response.status}`);
					}
					return response.arrayBuffer;
				}
			);
			text = remote.content;
			createdImages = remote.created;
		}
		// 与「排版选中内容」同一条流水线：中文 / 英文 / 标点 / 公式同时整一遍
		text = formatNoteText(text, this.getTextPipelineOptions());

		// 插在当前光标处；光标那一行前面已经有字时先空一行，免得标题粘在正文后面
		const cursor = editor.getCursor();
		const lineBeforeCursor = (editor.getLine(cursor.line) ?? '').slice(0, cursor.ch);
		const prefix = lineBeforeCursor.trim() === '' ? '' : '\n\n';
		try {
			editor.replaceSelection(`${prefix}${text}\n`);
		} catch (error) {
			// 写不进就回滚刚下载的图片，不留下没有任何笔记引用的文件
			await discardImportedFiles(this.app, createdImages);
			throw error;
		}

		const tail = failed ? '，后续分页抓取失败' : '';
		new Notice(`已导入 ${uniquePosts.length} 个楼层${tail}。`);

		if (settings.bangumiTitleMode === 'rename' && title) {
			await this.renameNoteToTitle(file, title);
		}
	}

	/** 用讨论主题标题重命名当前笔记；重名时追加序号，不改其它文件 */
	private async renameNoteToTitle(file: TFile, title: string): Promise<void> {
		const name = titleAsFileName(title);
		const folder = file.parent?.path ?? '';
		const base = folder ? `${folder}/${name}` : name;
		let target = `${base}.md`;
		let index = 2;
		while (target !== file.path && this.app.vault.getAbstractFileByPath(target) !== null) {
			target = `${base} ${index}.md`;
			index++;
		}
		if (target === file.path) return;
		try {
			await this.app.fileManager.renameFile(file, target);
		} catch (error) {
			console.error(`[ImageTransfer] 重命名笔记失败：${file.path} → ${target}`, error);
			new Notice('重命名失败，请打开开发者控制台查看错误信息。');
		}
	}

	/**
	 * 只排版**选中的那段内容**：转换选区里的外部图片 + 修复排版，笔记其余部分一个字符不动。
	 *
	 * 需要有这一项：整篇排版绕不开一个取舍 —— 一条消息的正文到哪儿结束。
	 * 作者自己接在消息下面写的行（`06集` 这类小标题、自己插的图）与消息正文之间
	 * 没有空行时，整篇排版只能把这些对象算作正文（改不了，猜不出来）。
	 * 选中一段再排版就没有这个歧义：**选中的是什么就排什么**。
	 *
	 * 排版结果用 `editor.replaceRange` 写回编辑器，因此**不写入磁盘**，
	 * 也就不会碰到笔记里没选中的部分（撤销一次即可回退）。选中内容的缩进跟随上下文
	 * （见 `typesetEditorRange` 与 `text/context-indent.ts`）：选区连同它所在的那一层一起排。
	 */
	async typesetSelection(file: TFile, editor: Editor): Promise<void> {
		const from = editor.posToOffset(editor.getCursor('from'));
		const to = editor.posToOffset(editor.getCursor('to'));
		if (to <= from || editor.getSelection().trim() === '') {
			new Notice('请先选中要排版的内容。');
			return;
		}

		await this.runner.run(
			{
				label: '排版选中内容',
				files: [file],
				failureMessage: '处理失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				const result = await this.typesetEditorRange(file, editor, from, to, SELECTION_FIX_PLAN);
				if (result.status === 'unchanged') {
					ctx.progress.clear();
					return '选中内容没有需要修改的地方。';
				}
				if (result.status === 'skipped') {
					ctx.progress.clear();
					return '选中内容已变化，本次未修改。';
				}
				ctx.progress.finish('排版完成');
				return `选中内容已排版。${this.describeLayoutSwitches()}`;
			}
		);
	}

	/**
	 * 粘贴为聊天记录：把剪贴板里的文字按**完整聊天记录格式**粘到光标处。
	 *
	 * 与 Ctrl+V 的区别只在头部：Ctrl+V 使用「提取为纯内容」（`fixPastedRange` → 纯内容选项，
	 * 不带用户名 / 日期 / 时间、消息之间不留空行、图片保持原顺序），这一项要的是带头部的完整格式。
	 * 排版选项两边共用同一批设置，只是头部开不开不同（见 `plainContentOptions`）。
	 *
	 * 图片与 Ctrl+V 走同一套导入（`autoTransferImagesOnPaste` 开关）：QQ 复制聊天记录时图片在
	 * 纯文本里是 `<img src="file://…">` 标签（`htmlImagesToMarkdown` 转成 Markdown 图片链接），
	 * 由 `transferImagesInText` 导入仓库、换成内部链接；套用默认尺寸（`autoSetImageSizeOnPaste`）
	 * 同样生效。写入编辑器失败时删掉刚导入的文件（`discardImportedFiles`）。
	 *
	 * 剪贴板里不像聊天记录（没有时间戳头部）时按原样粘贴 —— 不猜、也不改写用户粘的内容。
	 */
	async pasteAsChatLog(file: TFile, editor: Editor): Promise<void> {
		const rawText = await readClipboardText();
		if (!rawText.trim()) {
			new Notice('剪贴板里没有可粘贴的文字。');
			return;
		}

		await this.runner.run(
			{
				label: '粘贴为聊天记录',
				files: [file],
				failureMessage: '粘贴失败，请打开开发者控制台查看错误信息。',
			},
			async (ctx) => {
				const settings = this.getSettings();
				let text = rawText;
				let created: TFile[] = [];
				// 「导入外部图片」关着时保留原标签，不转换也不导入
				if (settings.autoTransferImagesOnPaste !== false) {
					const transferred = await transferImagesInText(
						this.app,
						settings,
						file,
						htmlImagesToMarkdown(rawText)
					);
					text = transferred.content;
					created = transferred.created;
				}

				// 完整头部格式：不套用 plainContentOptions（那是 Ctrl+V 专用的纯内容选项）
				let formatted = formatChatLog(text, this.getChatLogOptions());
				const sizeOptions = pastedImageSizeOptions(settings);
				if (sizeOptions) formatted = applyImageSize(formatted, sizeOptions).content;

				try {
					editor.replaceSelection(formatted);
				} catch (err) {
					await discardImportedFiles(this.app, created);
					throw err;
				}
				ctx.progress.finish('已粘贴');
				return '已按聊天记录格式粘贴。';
			}
		);
	}

	/**
	 * 粘贴自动修复：只处理本次粘贴的范围 `[start, 光标处)`。
	 *
	 * 粘贴范围由粘贴前的光标位置与粘贴后的光标位置确定，因此不需要判断
	 * "哪几行是作者自己写的"，也不会改动笔记的其它部分。
	 *
	 * 本次处理哪几项由各自的开关决定（`pasteFixPlanFrom`，设置面板「图片 → 粘贴」那一组）：
	 * **导入外部图片**（粘贴范围里的 `file:///D:\…` 复制进仓库、换成内部链接，与像不像聊天记录
	 * 无关）、**排版**（像聊天记录就整段排，不像就只把整块的缩进对齐到光标所在层）、
	 * **套用默认尺寸**（`|宽x高`）。三项合并在同一次写回里，撤销一次三项一起回退。
	 *
	 * @returns 内容是否有改动（调用方据此决定是否提示）
	 */
	async fixPastedRange(file: TFile, editor: Editor, start: number, endOverride?: number): Promise<boolean> {
		const plan = pasteFixPlanFrom(this.getSettings());
		debugTrace('fixPastedRange.start', {
			start, endOverride: endOverride ?? null,
			plan: plan ? { transfer: plan.transfer, typeset: plan.typeset, size: plan.size } : null,
			cursorFrom: editor.getCursor('from'),
			cursorTo: editor.getCursor('to'),
		});
		if (!plan) return false;

		const end = endOverride ?? editor.posToOffset(editor.getCursor('to'));
		debugTrace('fixPastedRange.end', { start, end });
		// Ctrl+V 粘进来的是「纯内容」：不带用户名 / 日期 / 时间，消息之间不留空行，
		// 图片保持原顺序（要带头部的完整格式使用右键「粘贴为聊天记录」，见 pasteAsChatLog）
		const result = await this.typesetEditorRange(file, editor, start, end, plan, true);
		debugTrace('fixPastedRange.result', result);
		return result.status === 'fixed';
	}

	/**
	 * 粘贴范围内的图片：按设置里的默认尺寸加上 `|宽x高`。
	 *
	 * 范围与文本修复相同（`[粘贴起点, 光标处)`），只改这个范围、不写盘，撤销一次即可回退。
	 * 处理其他插件的粘贴（Obsidian 自己存下的截图、其他插件插进来的图、粘贴文本里带的图片链接）；
	 * 本插件接管的粘贴（`pasteImages`）在 `fixPastedRange` 里已套用尺寸，不经过这里。
	 *
	 * 粘贴可能分几次写入编辑器（逐张存盘 / 转码，每存好一张才插一条链接），
	 * 所以由 `ui/paste-watch.ts` 的等待表在每次变化后重新调用；已有尺寸的图片不再改动，
	 * 重复执行是幂等的。规则见 `docs/reference_docs/rule-registry.ts` 的 `image.paste-size`。
	 *
	 * @returns 内容是否有改动
	 */
	async sizePastedRange(editor: Editor, start: number): Promise<boolean> {
		const options = pastedImageSizeOptions(this.getSettings());
		if (!options) return false;

		const end = editor.posToOffset(editor.getCursor('to'));
		if (end <= start) return false;

		const fromPos = editor.offsetToPos(start);
		const toPos = editor.offsetToPos(end);
		const text = editor.getRange(fromPos, toPos);
		// 粘贴范围里没有图片链接时跳过正则扫描（粘贴后每次输入都会调用这个方法）
		if (!text.includes('![')) return false;

		const result = applyImageSize(text, options, {
			inTableRow: isTableLineAt(editor.getValue(), start),
		});
		if (result.changed === 0 || result.content === text) return false;
		// 期间粘贴范围被改动过（用户又输入 / 其他插件插入了内容）：用旧偏移写回会覆盖用户刚输入的文字
		if (editor.getRange(fromPos, toPos) !== text) return false;

		await this.writeRange(editor, fromPos, toPos, result.content);
		return true;
	}

	/** 等一小段时间（毫秒） */
	private async waitMs(ms: number): Promise<void> {
		await new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });
	}

	/**
	 * 写回编辑器里的一段文本：先 `replaceRange`，普通文档里同步生效。
	 *
	 * 实时预览的表格单元格里 `replaceRange` 静默不写入（文档与 editor-change 都不变），
	 * 选区替换 `replaceSelection` 生效但要等表格编辑器异步提交（几毫秒到几十毫秒）。
	 * 所以校验文档确实变化后再返回；表格编辑器偶尔丢失第一次选区替换，文档未变时再试一次。
	 *
	 * @returns 是否走了选区替换的回退路径
	 */
	private async writeRange(
		editor: Editor,
		fromPos: EditorPosition,
		toPos: EditorPosition,
		text: string
	): Promise<boolean> {
		const before = editor.getValue();
		editor.replaceRange(text, fromPos, toPos);
		if (editor.getValue() !== before) return false;

		debugTrace('writeRange.fallback', { fromPos, toPos, textLength: text.length, valueLength: before.length });
		for (let attempt = 0; attempt < 2; attempt++) {
			editor.setSelection(fromPos, toPos);
			editor.replaceSelection(text);
			let changed = editor.getValue() !== before;
			for (let waited = 0; !changed && waited < 300; waited += 10) {
				await this.waitMs(10);
				changed = editor.getValue() !== before;
			}
			debugTrace('writeRange.afterSelection', {
				attempt, changed, valueLength: editor.getValue().length,
			});
			if (changed) return true;
			if (editor.getValue() !== before) return true;
		}
		return true;
	}

	/**
	 * 粘贴图片：本插件接管这次粘贴，把剪贴板里的图片一张一张存进附件夹
	 * （名字不重复、同时转成目标格式），再把剪贴板的文字与图片链接写进正文，最后处理一次粘贴范围。
	 *
	 * 接管理由与重名丢图问题的处理记录在 `docs/reference_docs/rule-registry.ts` 的 `image.paste-images`。
	 *
	 * 写回用编辑器自己的接口（`replaceRange`），**不写盘**：撤销一次即可回退。
	 * 导入外部图片 / 排版 / 套用默认尺寸三项与其他插件的粘贴共用同一套开关（`pasteFixPlanFrom`），
	 * 三项各自按对应开关执行，合并在同一次写回里。
	 *
	 * @param from / @param to 粘贴前选区（或光标）的字符偏移：写回时替换掉粘贴范围
	 * @returns 是否真的写了东西（一张图都没存下、也没有文字时为 `false`）
	 */
	async pasteImages(
		file: TFile,
		editor: Editor,
		from: number,
		to: number,
		images: PasteImage[],
		text: string
	): Promise<boolean> {
		debugTrace('pasteImages.start', {
			from, to, text, names: images.map(image => image.name),
			cursorFrom: editor.getCursor('from'), cursorTo: editor.getCursor('to'),
		});
		const links = await this.savePastedImages(file, images);
		// 表格单元格里用 `<br>` 连接：单元格里的原始换行会把表格行切断
		const tableAtFrom = isTableLineAt(editor.getValue(), from);
		const insertion = buildPasteText(text, links, tableAtFrom);
		debugTrace('pasteImages.afterSave', { links, insertion, tableAtFrom, from, to });
		if (insertion === '') return false;

		const fromPos = editor.offsetToPos(from);
		const toPos = editor.offsetToPos(to);
		// 插入后按新文档里这段文本的实际位置取范围：表格编辑器异步提交后可能重排列宽，旧偏移会失效
		let targetStart = from;
		let targetEnd = from + insertion.length;
		try {
			const fallback = await this.writeRange(editor, fromPos, toPos, insertion);
			if (fallback) await this.waitMs(30);
			const located = editor.getValue().indexOf(insertion);
			if (located >= 0) {
				targetStart = located;
				targetEnd = located + insertion.length;
			}
			debugTrace('pasteImages.afterReplace', {
				fromPos, toPos, fallback, located, targetStart, targetEnd,
				readBack: editor.getRange(editor.offsetToPos(targetStart), editor.offsetToPos(targetEnd)),
				valueLength: editor.getValue().length,
			});
		} catch (err) {
			debugTrace('pasteImages.replaceError', {
				error: err instanceof Error ? err.message : String(err),
				stack: err instanceof Error ? err.stack : '',
				fromPos, toPos,
			});
			throw err;
		}
		// 光标位于写入内容的末尾 —— 后面的修复 / 套用默认尺寸都按粘贴起点与光标位置取范围
		editor.setCursor(editor.offsetToPos(targetEnd));
		debugTrace('pasteImages.afterSetCursor', {
			cursorFrom: editor.getCursor('from'),
			cursorTo: editor.getCursor('to'),
			endOffset: editor.posToOffset(editor.getCursor('to')),
			expectedEnd: targetEnd,
		});

		// 导入外部图片 / 排版 / 套用默认尺寸，与其他插件的粘贴是同一套处理与开关（`pasteFixPlanFrom`）：
		// 本插件写进去的同样是"第一行在光标那一列、其余行顶格"，也照样可能带着外链图片
		const fixed = await this.fixPastedRange(file, editor, targetStart, targetEnd);
		debugTrace('pasteImages.afterFix', {
			fixed,
			docAround: editor.getValue().slice(Math.max(0, targetStart - 40), targetEnd + 80),
		});
		return true;
	}

	/**
	 * 把剪贴板里的图片存进附件夹（一张一张保存，名字按 `image/naming.ts` 的规则保证不重名）。
	 *
	 * 单张失败（读不出来 / 写不进仓库）时只记录日志并跳过该图，其余图片照常保存（与导入流程一致）。
	 *
	 * @returns 每张成功写入磁盘的图片对应的 `![[名字]]` 链接
	 */
	private async savePastedImages(file: TFile, images: PasteImage[]): Promise<string[]> {
		const settings = this.getSettings();
		const plan = settings.convertImportedImages === false ? null : resolveConvertPlan(settings);
		const folder = await getTargetAttachmentFolder(this.app, settings, file);
		const reservedPaths = new Map<string, string>();
		// 开始处理前把全库 basename 写入预留表：粘贴的图片不能与仓库里已有的图片重名
		const reservedBasenames = buildVaultBasenameMap(this.app);

		const links: string[] = [];
		for (const image of images) {
			try {
				const imported = await importImageBytes(
					this.app, settings, folder, image, plan, reservedPaths, reservedBasenames
				);
				links.push(`![[${imported.name}]]`);
			} catch (err) {
				console.error(` 粘贴的图片存不进仓库: ${image.name}`, err);
			}
		}
		return links;
	}

	/**
	 * 「排版选中内容」与粘贴自动修复共用的内核：排版编辑器里 `[from, to)` 这段文字。
	 *
	 * 两步与「快速修复聊天记录」一致：先把该范围里 `file:///D:\…` 这类图片导入仓库，再排版。
	 * 排版结果写回编辑器（不写盘）。
	 *
	 * 另外做三项只有这个地方才做得对的处理（前两项在 `text/context-indent.ts`）：
	 *
	 * - **跟随上下文缩进**：按起点那一行的续行前缀（光标处的空白 / `>` 链）给整段每一行加前缀，
	 *   在列表项里粘贴不再"第一行缩进、其余顶格"；上下文自己不一致时整块顶格；
	 * - **接缝不变**：排版结果首尾的换行数还原成该范围原来的换行结构，粘贴内容与上下文之间不再多出空行；
	 * - **写不进就回滚**：该范围在异步期间被改动（或编辑器拒绝写入）时，删除刚导入的文件 ——
	 *   链接没写上、文件留在仓库里，就是没有任何笔记引用的附件（见 `discardImportedFiles`）。
	 *
	 * 期间用户又改动了该范围（或该范围已被替换 / 删除）时不写回：
	 * 用旧的偏移写回会覆盖用户刚输入的文字。
	 *
	 * @param plan 本次处理哪几项（粘贴自动修复按开关给出，见 `pasteFixPlanFrom`；
	 *   「排版选中内容」固定为"导入外部图片与排版，不修改图片尺寸"）。
	 *   三项合并在同一次写回里，撤销一次一起回退。
	 */
	private async typesetEditorRange(
		file: TFile,
		editor: Editor,
		from: number,
		to: number,
		plan: RangeFixPlan,
		plainContent = false
	): Promise<RangeFixResult> {
		if (to <= from) return { status: 'skipped', chatLog: false, imported: 0 };

		// 缩进前缀按整篇计算：粘贴内容位于笔记的哪一层，只有全文才能确定
		const document = editor.getValue();
		const indent = resolveRangeIndent(document, from, to);

		// 排版要从起点那一行的行首开始替换（起点之前的缩进属于所在层，排版后由 `indent.prefix`
		// 重新写入）；只导入图片 / 只套用默认尺寸时不改行首缩进，直接从粘贴起点开始
		const replaceFrom = plan.typeset ? indent.from : from;
		const fromPos = editor.offsetToPos(replaceFrom);
		const toPos = editor.offsetToPos(to);
		// 记住替换范围内的原文：异步期间它变了就不写回（免得覆盖用户刚输入的内容）
		const text = editor.getRange(fromPos, toPos);

		// 排版只作用在粘贴内容的文字上：起点之前的缩进单独处理
		const pasted = editor.getRange(editor.offsetToPos(from), toPos);
		const fromLine = editor.offsetToPos(from).line;
		const valueLines = document.split('\n');
		debugTrace('typeset.entry', {
			from, to, replaceFrom, text, pasted,
			currentRange: editor.getRange(fromPos, toPos),
			posLine: fromLine, valueLineCount: valueLines.length,
			valueLine: (valueLines[fromLine] ?? '').slice(0, 160),
			valueLength: document.length,
		});
		if (!pasted.trim()) return { status: 'skipped', chatLog: false, imported: 0 };

		// ① 导入外部图片（与像不像聊天记录无关）：把粘贴范围里的外部路径图片导入仓库并换成内部链接
		let core = pasted;
		let created: TFile[] = [];
		if (plan.transfer) {
			const transferred = await transferImagesInText(this.app, this.getSettings(), file, core);
			core = transferred.content;
			created = transferred.created;
		}

		// ② 去掉行首的 @ 提及（「去掉 @ 提及」开着才做）：单条消息没有「昵称 + 时间」头部，
		//    识别不出聊天记录，但 QQ / 微信 复制时带上的那枚回复标记仍然要去掉；行中的 @ 不动
		if (plan.typeset && this.getChatLogOptions().stripMentions) {
			core = stripLeadingMentions(core, this.getChatLogOptions().mentionNames);
		}

		// ③ 排版（开了才做）：
		//    像聊天记录 —— 先去掉粘贴范围原有的那一层缩进，让流水线看到顶格的文本，
		//    排完版再由 `placeBlockAt` 整块放到光标那一层（顺序反了会覆盖正文自己的缩进）；
		//    不像 —— 正文一个字都不改（也不执行流水线），只把整块的行首缩进对齐到光标那一层：
		//    编辑器粘贴只把第一行放在光标那一列、其余行从第 0 列开始。
		const chatLog = plan.typeset && (looksLikeChatLog(core) || looksLikeBangumiLog(core));
		let typed = plan.typeset && chatLog ? dedentBy(core, indent.baseIndent) : core;
		if (chatLog) {
			// Ctrl+V 粘贴的内容使用「提取为纯内容」（头部与消息间空行都关掉、图片保持原顺序），
			// 「排版选中内容」与整篇排版使用完整的聊天记录格式；两种入口共用同一套选项，见 plainContentOptions
			const pipelineOptions = this.getTextPipelineOptions(
				plainContent ? this.getPlainChatOptions() : undefined
			);
			typed = placeBlockAt(formatNoteText(typed, pipelineOptions), indent.prefix);
		} else if (plan.typeset) {
			// 缩进对齐要连起点那一行的行首缩进一起处理（`shiftBlockTo` 去掉的正是这一截缩进，
			// 去掉后再按光标所在层加上，重复执行时缩进才不会逐次累加）；正文使用导入外部图片之后的文本
			const lead = text.substring(0, Math.max(0, from - replaceFrom));
			typed = shiftBlockTo(lead + core, indent.prefix);
		}

		// ④ 套用默认尺寸：只改链接里的尺寸别名，与 ③ 的排版互不干扰（同一次写回，撤销一次一起回退）
		//    表格行按整篇文档判定：粘贴范围只有单元格里的一段时，单看 `typed` 识别不出表格
		if (plan.size) {
			typed = applyImageSize(typed, plan.size, { inTableRow: isTableLineAt(document, from) }).content;
		}
		debugTrace('typeset.afterSize', { typed });
		const result = keepEdgeNewlines(pasted, typed);
		const unchanged: RangeFixResult = { status: 'unchanged', chatLog, imported: 0 };
		debugTrace('typeset.writeCheck', {
			result, text,
			current: editor.getRange(fromPos, toPos),
			same: result === text,
		});
		if (result === text) {
			// 没有写入任何内容：刚导入的文件全部删除（见 discardImportedFiles）
			await discardImportedFiles(this.app, created);
			return unchanged;
		}

		// 异步期间该范围被改动（用户又输入 / 其他插件插入了内容）：放弃写回，
		// 不能用旧偏移覆盖用户刚输入的文字。刚导入的图片必须回收：
		// 链接没有写入时，这些文件不会再被任何笔记引用（2026-09 那 40 个文件就是这样留下的）。
		if (editor.getRange(fromPos, toPos) !== text) {
			await discardImportedFiles(this.app, created);
			return { status: 'skipped', chatLog, imported: 0 };
		}

		try {
			await this.writeRange(editor, fromPos, toPos, result);
		} catch (err) {
			await discardImportedFiles(this.app, created);
			throw err;
		}
		return { status: 'fixed', chatLog, imported: created.length };
	}

	/**
	 * 修复一篇笔记的排版。
	 *
	 * 用 vault.process 做"读—改—写"：它会拿到最新内容再写回，
	 * 避免整库批处理时把编辑器里还没写入磁盘的改动覆盖掉（表现为"改了又弹回去"）。
	 * 全部排版步骤在 text/pipeline.ts 里按固定顺序串联，每一步都是幂等纯函数。
	 */
	private async typesetOne(file: TFile): Promise<boolean> {
		let changed = false;
		await this.app.vault.process(file, (content) => {
			const result = formatNoteText(content, this.getTextPipelineOptions());
			// 只有当输出内容发生了真正变化时才会写回，解决无限重复触发的 Bug
			if (result === content) return content;
			changed = true;
			return result;
		});
		return changed;
	}

	/** 把插件设置转换为排版流水线选项（`chatOptions` 用于替换聊天记录那一组，其余沿用设置） */
	private getTextPipelineOptions(chatOptions: ChatLogOptions = this.getChatLogOptions()): TextPipelineOptions {
		const settings = this.getSettings();
		return {
			leadingIndent: resolveLeadingIndentMode(settings.textLeadingIndentFix),
			chat: chatOptions,
			bangumi: getBangumiOptions(settings),
			// 序号与标题级别：只修不齐的地方（首项编号不是 1、父子标题差不止一级）
			listRenumber: settings.listRenumber,
			headingLevels: settings.headingLevelFix,
			// 智能公式：正文里的 `矩阵 A`、`n维`、`V(F)`、`x = 0` 自动套 `$…$`
			textMath: { wrapSymbols: settings.textMathWrapSymbols },
			mathLayout: settings.mathLayout,
			// 空格排版（排版格式）：中文 / 英文 / 数字 / 公式 / 标点之间的距离
			spacing: getSpacingOptions(settings),
			// 标签排版默认关闭（会挪动正文），关闭时整步跳过
			tags: settings.tagLayout ? { sort: settings.tagSort } : null,
			blockSort: settings.blockSort,
		};
	}

	/** 把插件设置转换为聊天记录排版选项 */
	private getChatLogOptions(): ChatLogOptions {
		const settings = this.getSettings();
		return {
			showUsername: settings.chatShowUsername,
			showDate: settings.chatShowDate,
			showTime: settings.chatShowTime,
			indent: resolveIndent(settings.chatIndent),
			imageOrder: settings.chatImageOrder,
			blankLineBetweenMessages: settings.chatBlankLineBetweenMessages,
			// 老 data.json 里没有这个字段 —— 当成开（默认值），用户不用手动打开就能拿到修复
			sortByTime: settings.chatSortByTime !== false,
			// 删正文的功能，只有明确打开才生效
			stripMentions: settings.chatStripMentions === true,
			// 用户名列表补上自动判断不了的昵称；列表外的提及照旧按空白与标点删
			mentionNames: parseMentionNames(settings.chatMentionNames),
			// 老 data.json 里没有这个字段 —— 当成开（默认值），新粘贴的记录才看得出差别
			mergeSameUser: settings.chatMergeSameUser !== false,
		};
	}

	/**
	 * 纯内容用的聊天记录选项：不显示用户名 / 日期 / 时间，消息之间不留空行，
	 * 图文消息保持原始顺序 —— 其余（缩进、排序、去 @）两种粘贴共用同一批设置
	 * （见 `plainContentOptions`）。
	 */
	private getPlainChatOptions(): ChatLogOptions {
		return plainContentOptions(this.getChatLogOptions());
	}

	/**
	 * 本次排版开启了哪几步 —— 结果提示里带一句。
	 * "为什么这篇没修"十有八九是某一项开关没开，先把它摆出来省得来回找。
	 */
	private describeLayoutSwitches(): string {
		const settings = this.getSettings();
		const enabled: string[] = [];
		if (resolveLeadingIndentMode(settings.textLeadingIndentFix) !== 'off') enabled.push('缩进与标记');
		enabled.push('聊天记录');
		enabled.push('Bangumi 讨论');
		if (settings.listRenumber) enabled.push('列表序号');
		if (settings.headingLevelFix) enabled.push('标题级别');
		if (settings.mathLayout) enabled.push('公式');
		if (settings.tagLayout) enabled.push(settings.tagSort ? '标签（含排序）' : '标签');
		if (settings.blockSort) enabled.push('内容块排序');
		return `已开启：${enabled.join('、')}。`;
	}

	// ------------------------------------------------------------------ 共用外壳

	/**
	 * 逐篇处理 + 统一汇总（原 main.ts 的 runPerFile）。
	 *
	 * 单篇失败**不中断整批**：记下失败的篇数继续执行完，最后在提示里说明并打日志。
	 * 以前一篇读不出来就会把后面所有笔记都跳过 —— 表现为"整库没修、单篇能修"。
	 *
	 * @param handle 单篇处理函数，返回本篇产生的改动数量（0 表示没有变化）
	 * @param success 汇总消息，参数为改动总数、已处理篇数、失败篇数
	 * @param after 全部处理完成后的收尾工作（如统一修正链接格式）
	 */
	private async runPerFile(
		label: string,
		files: TFile[],
		handle: (file: TFile, ctx: BatchContext) => Promise<number>,
		success: (total: number, processed: number, failed: number) => string,
		after?: () => Promise<void>
	): Promise<void> {
		await this.runner.run(
			{ label, files, failureMessage: '处理失败，请打开开发者控制台查看错误信息。', needsIndex: true },
			async (ctx) => {
				let total = 0;
				let processed = 0;
				let failed = 0;

				for (let i = 0; i < files.length; i++) {
					const file = files[i];
					if (file) {
						processed++;
						try {
							total += await handle(file, ctx);
						} catch (e) {
							// 单篇出错不拖垮整批：继续执行，最后一起汇报
							failed++;
							console.error(` [ImageTransfer] ${file.path} 处理失败：`, e);
						}
					}
					ctx.progress.step(i + 1);
				}
				if (after) {
					await after();
				}

				let finalMsg: string;
				if (total > 0) {
					ctx.progress.finish('处理完成');
					finalMsg = success(total, processed, failed);
				} else {
					ctx.progress.clear();
					finalMsg = '没有需要修改的内容。';
				}
				if (failed > 0) {
					finalMsg += ` 有 ${failed} 篇处理失败，详情见开发者控制台。`;
				}
				return finalMsg;
			}
		);
	}
}

/**
 * 读剪贴板里的纯文本（右键「粘贴为聊天记录」用）。
 *
 * 浏览器 / Electron 的 `readText` 在窗口失焦、剪贴板里只有图片时会 reject，
 * 把异常直接抛出只会得到一条意义不明的错误提示 —— 统一返回空字符串，由调用方提示"没有可粘贴的文字"。
 */
async function readClipboardText(): Promise<string> {
	try {
		return await navigator.clipboard.readText();
	} catch {
		return '';
	}
}
