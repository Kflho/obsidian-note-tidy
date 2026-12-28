import { MarkdownView, Menu, TFile } from 'obsidian';
import type { App, Editor, MenuItem, Plugin } from 'obsidian';
import { basePathOf, vaultPathFromResourceUrl } from '../image/copy';
import type { CopySelection } from '../image/rich-copy';
import { collectImageRefs, distinctImageRefs, pickImageRefs } from '../image/scan';
import type { ImageRef } from '../image/scan';
import type { ImageTransferSettings } from '../settings';
import type { TaskActions } from '../tasks';
import { parseAddedCommands, createCommandRegistry } from './menu-commands';
import type { CommandRegistryView } from './menu-commands';
import { OWN_MENU_ITEM, installMenuInjector, markOwnMenuItem, observeMenuInstance } from './menu-injector';
import type { ArmedMenu } from './menu-injector';
import type { MenuScope } from './menu-hidden';
import { UNKNOWN_SOURCE } from './menu-source';
import type { DetectedMenuItem, MenuSource } from './menu-source';

/**
 * 本插件往右键菜单里加的项，以及"这次右键点的是什么"的判断。
 *
 * ## 三个菜单、两种加法
 *
 * | 菜单 | 怎么加 | 备注 |
 * | --- | --- | --- |
 * | 笔记正文（`editor-menu`） | Obsidian 自己的事件，直接追加 | 官方口子，最稳 |
 * | 笔记里渲染出来的图片 | 菜单将要显示时插进去（见 menu-injector.ts） | 没有事件可用，只能接 `Menu.prototype` |
 * | 文件浏览器 | 不用加（本插件的"图片功能 / 文本排版"二级栏使用 `file-menu`） | 只参与"检测 + 隐藏" |
 *
 * 三个菜单都进同一套"检测 + 隐藏"：右键按下的那一刻判断作用域（图片 / 笔记 / 文件夹），
 * 之后那份菜单里加了什么都会被记下来，设置里勾掉的项不会被加进去。管理面板见
 * menu-manage-modal.ts。
 *
 * ## 为什么不接管菜单
 *
 * 社区里的图片插件基本都自己弹一份菜单（`preventDefault` 掉原生的），代价是原生项与
 * 其它插件加的项全没了。这里只**往里插自己的项**，谁都不删。
 *
 * ## 菜单项为什么都带"（Note Tidy）"
 *
 * 原生菜单里本来就有一项"复制图片"（复制的是位图，粘不到文件夹），不写清楚用户分不出
 * 点的是哪一个。
 */

/** 管理面板那一项（标题固定，设置里按标题隐藏它时用得上） */
export const MANAGE_MENU_TITLE = '管理右键菜单…（Note Tidy）';

/** 快速设置大小那一项 */
export const QUICK_SIZE_MENU_TITLE = '快速设置图片大小（Note Tidy）';

/** 快速修复聊天记录那一项（转换本文件内的外部图片 + 修复排版，一步做完） */
export const QUICK_FIX_MENU_TITLE = '快速修复聊天记录（Note Tidy）';

/** 只排版选中内容那一项（转换选区里的外部图片 + 修复排版，笔记其余部分不动） */
export const TYPESET_SELECTION_MENU_TITLE = '排版选中内容（Note Tidy）';

/** 右键「粘贴为聊天记录」那一项（剪贴板里的文字按完整聊天记录格式粘进来） */
export const PASTE_CHAT_MENU_TITLE = '粘贴为聊天记录（Note Tidy）';

/** 我们自己往菜单里加的一项 */
export interface OwnMenuEntry {
	title: string;
	icon: string;
	action: () => void;
	/** 当前不可用时菜单项显示为灰色，点击不执行 */
	disabled?: boolean;
}

/** 本插件菜单项的键（设置里的开关、管理面板、命令审计都按它对齐） */
export type OwnItemKey = 'copy' | 'quickSize' | 'quickFix' | 'typesetSelection' | 'pasteChat' | 'manage' | 'imageSubmenu' | 'textSubmenu';

/** 文件菜单里那两个二级栏的标题（`menus.ts` 用它加菜单，面板用它显示） */
export const IMAGE_SUBMENU_TITLE = '图片功能';
export const TEXT_SUBMENU_TITLE = '文本排版';

/**
 * 「整理图片」的名称。
 *
 * 命令面板（`tidy-images`）、文件 / 文件夹右键的「图片功能」二级栏、左侧栏图标提示语
 * 共用这一份图片。转换格式、合并重复图片、清理未引用图片这三步写在管理面板的说明与
 * README 中，菜单与命令面板只显示名称。
 */
export const TIDY_IMAGES_LABEL = '整理图片';

/**
 * 这几项各自的图标与说明（管理面板显示用）。
 * 标题不放这里：`copy` 那条会写成「复制 3 张图片」，按张数计算。
 */
export const OWN_ITEMS: Record<OwnItemKey, { title: string; icon: string; desc: string }> = {
	copy: { title: '复制图片（Note Tidy）', icon: 'copy', desc: '复制图片文件，可粘贴到文件夹或聊天窗口。' },
	quickSize: { title: QUICK_SIZE_MENU_TITLE, icon: 'image', desc: '用默认尺寸修改当前笔记的图片大小。' },
	quickFix: { title: QUICK_FIX_MENU_TITLE, icon: 'zap', desc: '导入当前笔记的外部图片，并修复整篇排版。' },
	typesetSelection: { title: TYPESET_SELECTION_MENU_TITLE, icon: 'wand-2', desc: '只排版选中内容，并导入选区中的外部图片。' },
	pasteChat: { title: PASTE_CHAT_MENU_TITLE, icon: 'clipboard-paste', desc: '按完整聊天记录格式粘贴剪贴板内容。' },
	manage: { title: MANAGE_MENU_TITLE, icon: 'settings-2', desc: '打开右键菜单管理面板。' },
	imageSubmenu: { title: IMAGE_SUBMENU_TITLE, icon: 'image', desc: '导入外部图片、重命名、整理位置、整理图片、设置大小。' },
	textSubmenu: { title: TEXT_SUBMENU_TITLE, icon: 'message-square', desc: '修复笔记排版。' },
};

/**
 * 本插件的六项分别出现在哪些菜单里（管理面板按这一层分节显示）。
 * 与实现是同一份事实，改一处记得改另一处 —— test/image-menu.test.ts 会对着核。
 */
export const OWN_ITEM_SCOPES: Record<OwnItemKey, MenuScope[]> = {
	copy: ['image', 'note'],
	quickSize: ['image', 'note'],
	quickFix: ['image', 'note'],
	// 「排版选中内容」只在笔记正文菜单里：没有选区就没什么可排的
	typesetSelection: ['note'],
	// 「粘贴为聊天记录」只在笔记正文菜单里：剪贴板内容要粘进编辑器
	pasteChat: ['note'],
	manage: ['image', 'note', 'folder'],
	imageSubmenu: ['folder'],
	textSubmenu: ['folder'],
};

/** 由本模块**插进菜单**的项；其余自有项（文件菜单那两个二级栏）由 `menus.ts` 加 */
export const INJECTED_ITEM_KEYS: OwnItemKey[] = ['copy', 'quickSize', 'quickFix', 'manage'];

/**
 * 本插件自己的菜单项 ↔ 命令 ID。
 *
 * 右键菜单里的每一项都必须在命令面板里有对应命令（`test/commands.test.ts` 会照着核）——
 * 文件菜单与编辑器菜单由那两张审计表看着，**注入进图片 / 文件夹菜单的项**就靠这张表。
 * `null` = 容器项（二级栏）：它本身不是命令，里面的每条命令都在文件菜单审计表里。
 */
export const OWN_ITEM_COMMANDS: Record<OwnItemKey, string | null> = {
	copy: 'copy-images-to-clipboard',
	quickSize: 'quick-set-image-size-current-note',
	quickFix: 'quick-fix-chat-log-current-note',
	typesetSelection: 'typeset-selection',
	pasteChat: 'paste-as-chat-log',
	manage: 'manage-image-menu',
	imageSubmenu: null,
	textSubmenu: null,
};

/** 三个菜单各自"最近一次右键时看到的项"（带来源，管理面板靠它列清单） */
const detectedByScope: Record<MenuScope, DetectedMenuItem[]> = { image: [], note: [], folder: [] };

/** 某个菜单最近一次检测到的项（只有标题，保留旧接口） */
export function lastDetectedMenuItems(scope: MenuScope): string[] {
	return detectedByScope[scope].map(item => item.title);
}

/** 某个菜单最近一次检测到的项与来源（副本，调用方改不到内部状态） */
export function lastDetectedMenuEntries(scope: MenuScope): DetectedMenuItem[] {
	return detectedByScope[scope].map(item => ({ title: item.title, source: { ...item.source } as MenuSource }));
}

/** 记下某个菜单最近一次看到的项目（只有标题；同名项沿用上一次记录到的来源） */
export function recordDetectedMenuItems(scope: MenuScope, items: string[]): void {
	const previous = new Map(detectedByScope[scope].map(item => [item.title, item.source]));
	detectedByScope[scope] = items.map(title => ({ title, source: previous.get(title) ?? UNKNOWN_SOURCE }));
}

/** 记下某个菜单最近一次看到的项目与来源 */
export function recordDetectedMenuEntries(scope: MenuScope, entries: DetectedMenuItem[]): void {
	detectedByScope[scope] = entries.map(item => ({
		title: item.title,
		source: { ...item.source } as MenuSource,
	}));
}

/** 菜单 / 提示里的文案：一张就说"复制图片"，多张说"复制 N 张图片" */
export function copyMenuTitle(count: number): string {
	return count > 1 ? `复制 ${count} 张图片（Note Tidy）` : '复制图片（Note Tidy）';
}

/**
 * 本插件在本次菜单中添加的项（顺序即显示顺序）。
 *
 * - 「复制图片」「快速设置图片大小」「快速修复聊天记录」：只在笔记内的两个菜单中出现
 *   （图片菜单与正文菜单）；文件夹菜单没有可复制的图片，也没有当前笔记可修改大小或排版；
 * - 「管理右键菜单」：三个菜单中都提供。它是管理功能的入口，
 *   某个菜单缺少该项时，用户无法从该菜单进入管理面板（2026-09 的反馈）。
 *
 * 开关一律为"开启 = 显示"。本插件的项只受自身开关控制，不通过"按标题隐藏"处理
 * （见 menu-injector.ts 的 OWN_MENU_ITEM）。
 */
export function ownMenuEntries(options: {
	scope: MenuScope;
	settings: ImageTransferSettings;
	/** 这次涉及哪些图片（空数组 = 不插"复制图片"） */
	refs: ImageRef[];
	/** 有没有笔记可操作（"快速设置图片大小"与"快速修复聊天记录"要整篇笔记） */
	hasFile: boolean;
	/** 编辑器里有没有选中内容（"排版选中内容"要有选区才有意义；省略 = 没有） */
	hasSelection?: boolean;
	copy: () => void;
	quickSize: () => void;
	quickFix: () => void;
	/** 「排版选中内容」的动作（只在笔记正文菜单里用到；省略 = 不插这一项） */
	typesetSelection?: () => void;
	/** 「粘贴为聊天记录」的动作（只在笔记正文菜单里用到；省略 = 不插这一项） */
	pasteChat?: () => void;
	manage: () => void;
}): OwnMenuEntry[] {
	const entries: OwnMenuEntry[] = [];
	const insideNote = options.scope !== 'folder';

	if (insideNote && options.settings.imageMenuCopyItem !== false && options.refs.length > 0) {
		// 张数按去重后的算：同一张图在选区里出现两次，剪贴板里也只放一份
		entries.push({ title: copyMenuTitle(distinctImageRefs(options.refs).length), icon: OWN_ITEMS.copy.icon, action: options.copy });
	}
	if (insideNote && options.settings.imageMenuQuickSizeItem !== false && options.hasFile) {
		entries.push({ title: QUICK_SIZE_MENU_TITLE, icon: OWN_ITEMS.quickSize.icon, action: options.quickSize });
	}
	if (insideNote && options.settings.imageMenuQuickFixItem !== false && options.hasFile) {
		entries.push({ title: QUICK_FIX_MENU_TITLE, icon: OWN_ITEMS.quickFix.icon, action: options.quickFix });
	}
	if (options.scope === 'note' && options.settings.imageMenuTypesetItem !== false &&
		options.hasFile && options.hasSelection && options.typesetSelection) {
		entries.push({
			title: TYPESET_SELECTION_MENU_TITLE,
			icon: OWN_ITEMS.typesetSelection.icon,
			action: options.typesetSelection,
		});
	}
	if (options.scope === 'note' && options.settings.noteMenuPasteChatItem !== false &&
		options.hasFile && options.pasteChat) {
		entries.push({
			title: PASTE_CHAT_MENU_TITLE,
			icon: OWN_ITEMS.pasteChat.icon,
			action: options.pasteChat,
		});
	}
	if (options.settings.imageMenuManageItem !== false) {
		entries.push({ title: MANAGE_MENU_TITLE, icon: OWN_ITEMS.manage.icon, action: options.manage });
	}

	return entries;
}

/**
 * 用户追加到右键菜单的命令项（来自设置 `menuAddedCommands`）。
 *
 * 命令在配置时不存在或当前不可用时跳过或置灰：菜单项只在命令存在时插入，
 * 不可用的命令仍显示为灰色项，点击不会执行。
 */
export function addedCommandEntries(
	scope: MenuScope,
	settings: ImageTransferSettings,
	registry: CommandRegistryView
): OwnMenuEntry[] {
	const ids = parseAddedCommands(settings.menuAddedCommands)[scope];
	const entries: OwnMenuEntry[] = [];

	for (const id of ids) {
		const command = registry.find(id);
		if (!command) continue;
		const icon = typeof command.icon === 'string' && command.icon !== '' ? command.icon : 'command';
		entries.push({
			title: command.name,
			icon,
			action: () => { registry.execute(id); },
			disabled: !registry.isAvailable(command),
		});
	}

	return entries;
}

/**
 * 把我们的项加进一份菜单（三个入口共用）。
 *
 * 每一项的构建函数都打上 `OWN_MENU_ITEM` 记号：注入器看到记号就原样放行 ——
 * 我们自己的项不会被隐藏名单误伤，也不会混进"检测到的项"里。DOM 上同时打标记类，
 * 重排时按标记找到本插件的项，标题与原生项相同时也不会移动错误。
 */
export function addOwnMenuItems(menu: Menu, entries: OwnMenuEntry[]): void {
	for (const entry of entries) {
		const builder = (item: MenuItem): void => {
			item.setTitle(entry.title).setIcon(entry.icon).onClick(entry.action);
			if (entry.disabled === true) item.setDisabled(true);
			markOwnMenuItem(item);
		};
		(builder as { [OWN_MENU_ITEM]?: boolean })[OWN_MENU_ITEM] = true;
		menu.addItem(builder);
	}
}

/**
 * 编辑器里这次涉及的图片 + 选区原文。
 *
 * 选区里有图片就取选区里的（批量），没有才回退到光标处那一项
 * （右键点在图片上时，光标就在那条链接里）。
 * 选区原文一并给出：里面有文字时"复制图片"要连文字一起复制（图文混排，见 `rich-copy.ts`）。
 */
export function editorImagePicks(editor: Editor): { refs: ImageRef[]; selection: CopySelection | null } {
	const from = editor.posToOffset(editor.getCursor('from'));
	const to = editor.posToOffset(editor.getCursor('to'));
	const selection = to > from ? { from, to } : null;

	return {
		refs: pickImageRefs(editor.getValue(), editor.posToOffset(editor.getCursor()), selection),
		selection: selection ? { text: editor.getSelection(), from: selection.from } : null,
	};
}

/** 只要图片引用时用它（判定与 `editorImagePicks` 完全同一份） */
export function editorImageRefs(editor: Editor): ImageRef[] {
	return editorImagePicks(editor).refs;
}

/**
 * 编辑器里**真正选中**的图片；没有选区时返回空数组。
 *
 * 不能把 `editorImagePicks` 当作"选区"：没有选区时，它返回光标所在的那一条图片引用。
 * 在实时预览里点击图片、滚动滚轮都不会移动编辑器光标；光标停在上一次点击的图片上时，
 * 右键另一张图片，菜单会复制上一次那张图片（2026-11 用户报告：复制一张图片后，右键另一张
 * 图片，粘贴后仍是第一张）。图片右键菜单需要用户实际选中的内容，因此本函数只处理
 * `getCursor('from')` 到 `('to')` 之间的正文；光标位置不参与判断。
 */
export function selectedImageRefs(editor: Editor): ImageRef[] {
	const from = editor.posToOffset(editor.getCursor('from'));
	const to = editor.posToOffset(editor.getCursor('to'));
	if (to <= from) return [];
	return collectImageRefs(editor.getValue().slice(from, to), from);
}

// ------------------------------------------------------------------ 右键上下文

/** 本次右键的上下文；null = 没有记录（注入器原样放行） */
let armed: ArmedMenu | null = null;

/** 记录右键上下文（右键按下时调用）：记下本次点击的对象与位置，供菜单构建与显示时读取 */
function armMenu(doc: Document, context: ArmedMenu): void {
	armed = context;

	// 清除时只处理本次记录（连续右键两次时，先前安排的定时器不能清掉后一次的上下文）
	const disarm = (): void => {
		if (armed === context) armed = null;
	};
	// Obsidian 1.16 的 `Menu.forEvent` 把 `showAtMouseEvent` 排到下一个宏任务（setTimeout 0），
	// 因此 contextmenu 派发后等待一小段时间再清除；未收到 contextmenu（按 Esc、拖动）时由超时清除
	doc.addEventListener('contextmenu', () => { window.setTimeout(disarm, 200); }, { capture: true, once: true });
	window.setTimeout(disarm, 1500);
}

/**
 * 按右键位置判断作用域，三种情况分别处理：
 * 笔记中渲染的图片 → `image`；笔记正文 → `note`；文件浏览器 → `folder`。
 * 都不属于（画布、悬浮预览、状态栏等）时返回 null，该菜单不参与管理。
 */
function armedMenuFor(app: App, evt: MouseEvent): ArmedMenu | null {
	if (evt.button !== 2) return null;

	const element = evt.target as HTMLElement | null;
	if (!element || typeof element.closest !== 'function') return null;

	// ① 笔记里渲染出来的图片（阅读模式与 Live Preview 都算）
	// 实时预览的图片右下角有缩放角标（.image-resize-corner），点在图片容器或角标上也算图片菜单
	const image = element.closest('img')
		?? element.closest('.internal-embed.image-embed')?.querySelector('img')
		?? null;
	if (image) {
		const view = markdownViewFor(app, image);
		const file = view?.file ?? null;
		if (!view || !file) return null;
		const refs = renderedImageRefs(app, view, image);
		return refs.length > 0 ? { scope: 'image', file, refs } : null;
	}

	// ② 笔记正文（编辑器菜单 / 阅读模式的文字菜单）
	const view = markdownViewFor(app, element);
	if (view) return { scope: 'note', file: view.file ?? null };

	// ③ 文件浏览器（文件、文件夹、空白处都算）
	if (element.closest('.workspace-leaf-content[data-type="file-explorer"]')) return { scope: 'folder' };

	return null;
}

/**
 * 注册右键菜单相关的三个入口（main.ts 调用）。
 *
 * @param plugin 注册事件（使用 register* 助手，卸载时自动清掉）
 * @param actions 任务实现
 * @param getSettings 读设置（开关与隐藏名单实时生效，不用重载插件）
 */
export function registerImageMenu(
	plugin: Plugin,
	actions: TaskActions,
	getSettings: () => ImageTransferSettings
): void {
	const app = plugin.app;
	const registry = createCommandRegistry(app, plugin.manifest.id);

	// 入口一：笔记正文右键 —— Obsidian 自己的编辑器菜单，直接追加
	plugin.registerEvent(
		app.workspace.on('editor-menu', (menu, editor, info) => {
			// 先观察这份菜单实例：编辑器菜单不一定使用插件的 Menu 类，
			// 仅靠原型补丁无法读取它添加的项（笔记菜单一直为空的原因）
			observeMenuInstance(menu, {
				scope: 'note',
				getSettings,
				ownPluginId: plugin.manifest.id,
				onDetected: (scope, items, entries) => {
					if (entries) recordDetectedMenuEntries(scope, entries);
					else recordDetectedMenuItems(scope, items);
				},
			});

			const file = info.file;
			const picks = editorImagePicks(editor);
			const refs = picks.refs;
			const hasSelection = editor.getSelection().trim() !== '';
			const settings = getSettings();
			const entries = [
				...ownMenuEntries({
					scope: 'note',
					settings,
					refs,
					hasFile: file !== null,
					hasSelection,
					copy: () => { if (file) void actions.copyImages(file, refs, picks.selection); },
					quickSize: () => { if (file) void actions.quickSetImageSize(file); },
					quickFix: () => { if (file) void actions.quickFixChatLog(file); },
					typesetSelection: () => { if (file) void actions.typesetSelection(file, editor); },
					pasteChat: () => { if (file) void actions.pasteAsChatLog(file, editor); },
					manage: () => actions.openMenuManager('note'),
				}),
				...addedCommandEntries('note', settings, registry),
			];
			addOwnMenuItems(menu, entries);
		})
	);

	// 入口二 / 三：图片菜单与文件夹菜单 —— 都在菜单将要显示时插我们的项（检测与隐藏也在这种方式上）
	installMenuInjector(Menu, {
		getSettings,
		isArmed: () => armed,
		ownPluginId: plugin.manifest.id,
		onDetected: (scope, items, entries) => {
			if (entries) recordDetectedMenuEntries(scope, entries);
			else recordDetectedMenuItems(scope, items);
		},
		onShow: (menu, context) => {
			// 笔记正文菜单通过上方的 editor-menu 事件处理，这里不插入
			if (context.scope === 'note') return [];

			// 文件夹菜单只添加"管理右键菜单"与追加命令（没有可复制的图片，也没有当前笔记可修改大小）
			const file = context.file ?? null;
			const refs = context.refs ?? [];
			const settings = getSettings();
			const entries = [
				...ownMenuEntries({
					scope: context.scope,
					settings,
					refs,
					hasFile: file !== null,
					hasSelection: false,
					copy: () => { if (file) void actions.copyImages(file, refs); },
					quickSize: () => { if (file) void actions.quickSetImageSize(file); },
					quickFix: () => { if (file) void actions.quickFixChatLog(file); },
					typesetSelection: () => { /* 图片 / 文件夹菜单里没有编辑器选区 */ },
					manage: () => actions.openMenuManager(context.scope),
				}),
				...addedCommandEntries(context.scope, settings, registry),
			];
			addOwnMenuItems(menu, entries);
			// 返回添加的菜单项标题：菜单显示后按该顺序把这些项移到最前面
			return entries.map(entry => entry.title);
		},
		onCleanup: (cleanup) => plugin.register(cleanup),
	});

	const attach = (doc: Document): void => {
		plugin.registerDomEvent(doc, 'mousedown', (evt: MouseEvent) => {
			const context = armedMenuFor(app, evt);
			if (context) armMenu(doc, context);
		}, { capture: true });
	};
	attach(document);
	// 弹出窗口各有各的 document，得单独注册一份
	plugin.registerEvent(app.workspace.on('window-open', (_workspaceWindow, win) => attach(win.document)));
}

// ------------------------------------------------------------------ DOM 侧辅助

/** 这个元素属于哪个 markdown 视图（多面板 / 弹出窗口里不能只看"当前视图"） */
export function markdownViewFor(app: App, element: HTMLElement): MarkdownView | null {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view;
		if (view instanceof MarkdownView && view.contentEl.contains(element)) return view;
	}
	return null;
}

/**
 * 图片菜单这次复制哪些图。
 *
 * 编辑视图（源码 / 实时预览）以**编辑器选区**为准：与状态栏、笔记菜单、Ctrl+C 同一份来源，
 * 选区里有几张就复制几张。实时预览只把视口内的图片渲染成 DOM，按渲染结果取会明显偏少
 * （2026-11 用户报"全选后只复制了一两百张，笔记里是六百多张"）。**光标停在哪张图片上不构成选区**：
 * 实时预览里点击图片、滚动滚轮都不会移动光标，按光标取图会复制上一次点击的图片（见 `selectedImageRefs`）。
 *
 * 阅读视图没有编辑器选区，只能看 DOM 选区跨过的图片。没有选区时一律只复制点中的那一张。
 *
 * @param sourceMode 是不是编辑视图（`MarkdownView.getMode() !== 'preview'`）
 * @param editorRefs 编辑器**选区**里的图片（不是光标处的图片）
 * @param domRefs 阅读视图里 DOM 选区跨过的图片
 * @param clicked 点中的那一张
 */
export function pickImageScopeRefs(options: {
	sourceMode: boolean;
	editorRefs: ImageRef[];
	domRefs: ImageRef[];
	clicked: ImageRef | null;
}): ImageRef[] {
	const selected = options.sourceMode ? options.editorRefs : options.domRefs;
	if (selected.length > 0) return selected;
	return options.clicked ? [options.clicked] : [];
}

/** 这次要复制的图片：编辑视图看**真正的编辑器选区**，阅读视图看 DOM 选区，没选就只复制点中的这张 */
function renderedImageRefs(app: App, view: MarkdownView, image: HTMLImageElement): ImageRef[] {
	const sourceMode = view.getMode() !== 'preview';
	const editor = view.editor;
	// 光标停在哪张图片上不构成选区：实时预览里点击图片 / 滚动滚轮不会移动光标，
	// 按 `editorImagePicks` 取图会复制上一次点击的图片（见 selectedImageRefs）
	const editorRefs = sourceMode && editor ? selectedImageRefs(editor) : [];

	const domRefs: ImageRef[] = [];
	if (!sourceMode) {
		for (const element of imagesInSelection(image, view)) {
			const ref = imageRefOf(app, view, element);
			if (ref) domRefs.push(ref);
		}
	}

	return pickImageScopeRefs({
		sourceMode,
		editorRefs,
		domRefs,
		clicked: imageRefOf(app, view, image),
	});
}

/** DOM 选区跨过了视图里的哪几张图（没选中 / 选区里没有图时返回空数组） */
function imagesInSelection(image: HTMLImageElement, view: MarkdownView): HTMLImageElement[] {
	const selection = image.ownerDocument.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) return [];

	const range = selection.getRangeAt(0);
	return Array.from(view.contentEl.querySelectorAll('img'))
		.filter(candidate => range.intersectsNode(candidate));
}

/** 一个 `<img>` 元素 → 一条图片引用；解析不出仓库文件时返回 null */
function imageRefOf(app: App, view: MarkdownView, image: HTMLImageElement): ImageRef | null {
	const sourcePath = view.file?.path;
	if (!sourcePath) return null;

	const target = linkTargetOf(app, image);
	if (!target) return null;

	// 同步确认该图片属于仓库文件；无法确认时不处理该菜单
	const native = app.metadataCache.getFirstLinkpathDest(target, sourcePath);
	const file = native instanceof TFile ? native : app.vault.getAbstractFileByPath(target);
	return file instanceof TFile ? { target, kind: 'wiki', from: 0, to: 0 } : null;
}

/**
 * 从元素上取出链接目标。
 *
 * 优先 `internal-embed` 的 `src`（Obsidian 渲染嵌入时把原始链接写在这里，
 * 可能带 `../` 前缀）；拿不到才退回到 `img.src` 里的资源 URL（`app://local/…`）。
 */
function linkTargetOf(app: App, image: HTMLImageElement): string | null {
	const embedSrc = image.closest('.internal-embed')?.getAttribute('src') ?? '';
	const src = (embedSrc || image.getAttribute('src') || '').trim();
	if (src === '') return null;

	if (!src.includes('://')) return src.replace(/^(\.\.\/)+/, '');

	const basePath = basePathOf(app);
	return basePath ? vaultPathFromResourceUrl(src, basePath) : null;
}
