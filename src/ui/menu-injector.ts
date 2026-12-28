import type { Menu, MenuItem, TFile } from 'obsidian';
import type { ImageRef } from '../image/scan';
import type { ImageTransferSettings } from '../settings';
import { isHiddenItem, parseHiddenItems } from './menu-hidden';
import type { HiddenItems, MenuScope } from './menu-hidden';
import { sourceFromStack, UNKNOWN_SOURCE } from './menu-source';
import type { DetectedMenuItem, MenuSource } from './menu-source';

/**
 * 右键菜单的"观察与插项"（三个菜单共用一份实现）。
 *
 * ## 接 `Menu.prototype` 的原因
 *
 * Obsidian 没给插件"往原生菜单追加一项"的接口，也没给"这个菜单里有什么"的接口：
 * 社区里的图片插件基本都自己弹一份菜单（`preventDefault` 掉原生的），代价是原生项与
 * 其它插件的项全没了。本插件不接管菜单，改成**在菜单正在建 / 将要显示的时候读取一次**：
 *
 * - `addItem`：记下这一项叫什么，并按设置里那份隐藏名单决定要不要真的加进去；
 * - `showAtMouseEvent` / `showAtPosition`：菜单已建完、还没显示 —— 我们的项在这里插，
 *   才排在所有原生项的后面（在第一个 `addItem` 时插会插进菜单中间）。
 *
 * 只有在记录到右键上下文时才修改菜单（右键按下时判断本次点击的是图片 / 笔记正文 / 文件浏览器），
 * 其余时候三个方法保持原样。插件卸载时还原。
 *
 * ## 右键上下文与作用域
 *
 * 一次右键上下文记录对应一次右键操作（见 image-menu.ts 的 mousedown）：菜单对象可能被 Obsidian 复用，
 * 因此菜单对象上记录本次右键的编号；编号不一致时说明是上一次右键留下的记号，不再处理。
 */

/** 这次右键点在哪、点什么 */
export interface ArmedMenu {
	scope: MenuScope;
	/** 笔记正文 / 图片嵌入所在的那篇笔记（文件夹菜单没有） */
	file?: TFile | null;
	/** 图片菜单：这次要复制的图片（选区里的那几张，或点中的这张） */
	refs?: ImageRef[];
}

export interface MenuInjectorOptions {
	getSettings: () => ImageTransferSettings;
	/** 这次右键的上下文；null = 不管，三个方法都原样放行 */
	isArmed: () => ArmedMenu | null;
	/** 菜单将要显示：添加本插件的项（返回添加的标题，用于把这些项移到菜单最前） */
	onShow?: (menu: Menu, armed: ArmedMenu, detected: string[]) => string[] | void;
	/** 记录右键上下文期间看到的菜单项（每次右键重新记录；entries 带来源） */
	onDetected?: (scope: MenuScope, items: string[], entries?: DetectedMenuItem[]) => void;
	/** 本插件 ID：解析来源时跳过本插件自己的注入层 */
	ownPluginId?: string;
	/** 来源解析（测试可替换）；默认读取调用栈里的 plugin: 地址 */
	resolveSource?: (stack: string | undefined) => MenuSource;
	/** 卸载时还原（插件里传 `plugin.register`） */
	onCleanup?: (cleanup: () => void) => void;
}

/**
 * 记录在菜单对象上的记号：值为本次右键的编号，不使用布尔值。
 * 菜单对象可能被复用，编号不一致时说明是上一次右键留下的记号。
 *
 * 记号保存在菜单对象的 Symbol 属性上，不把 `this` 存入模块变量：后者是 `no-this-alias`
 * 禁止的写法（闭包会多保留一份菜单的引用）；Symbol 属性随菜单对象一起回收。
 */
const ARM_MARK = Symbol('noteTidyMenuArm');

/**
 * 本插件菜单项的记号（打在构建函数上，见 image-menu.ts 的 addOwnMenuItems）。
 *
 * 本插件的项也通过 `menu.addItem` 添加，因此同样会经过这个补丁。不排除时有两个后果：
 * 1. 被隐藏名单过滤：标题一旦进入名单，"管理右键菜单"就无法打开（2026-09 的 bug）；
 * 2. 混入检测结果：管理面板会把它误记为其他来源的项。
 *
 * 本插件的项只受自身开关控制，因此任何添加路径（注入的项 / `editor-menu` 追加的项）都不过滤它。
 */
export const OWN_MENU_ITEM = Symbol('noteTidyOwnMenuItem');

/** 本插件菜单项在 DOM 上的标记类：重排与检测时按它识别，避免同名项混淆 */
export const OWN_MENU_ITEM_CLASS = 'note-tidy-own-menu-item';

/** 给已经成为菜单项的 DOM 打本插件标记（测试替身没有 dom 时跳过） */
export function markOwnMenuItem(item: MenuItem): void {
	const dom = (item as { dom?: HTMLElement }).dom;
	if (!dom) return;
	const holder = dom as HTMLElement & { addClass?: (cls: string) => void };
	if (typeof holder.addClass === 'function') holder.addClass(OWN_MENU_ITEM_CLASS);
	else holder.classList?.add(OWN_MENU_ITEM_CLASS);
}

function isOwnElement(element: Element): boolean {
	const holder = element as Element & { hasClass?: (cls: string) => boolean };
	if (typeof holder.hasClass === 'function') return holder.hasClass(OWN_MENU_ITEM_CLASS);
	return holder.classList?.contains(OWN_MENU_ITEM_CLASS) === true;
}

/** 这个构建函数是在加我们自己的项吗 */
function isOwnMenuItem(builder: (item: MenuItem) => unknown): boolean {
	return (builder as { [OWN_MENU_ITEM]?: boolean })[OWN_MENU_ITEM] === true;
}

/** 读取当前调用栈（拿不到时返回 undefined） */
function captureStack(): string | undefined {
	try {
		return new Error().stack;
	} catch {
		return undefined;
	}
}

/** 我们自己的菜单项标题都带这个后缀（从 DOM 里读回来的项只能靠它识别出来） */
const OWN_TITLE_SUFFIX = '（Note Tidy）';

/** 这个标题是不是我们自己加的项 */
function isOwnTitle(title: string): boolean {
	return title.trim().endsWith(OWN_TITLE_SUFFIX);
}

type MarkedMenu = Menu & { [ARM_MARK]?: number };

/**
 * 从菜单的 DOM 里读一遍项目标题。
 *
 * 菜单项渲染成 `.menu-item` 里套一个 `.menu-item-title`；分隔线没有标题，自然被跳过。
 * 读取 DOM 是为了补上"在事件传入这份菜单**之前**就已添加的项"（这些项没有接口可以枚举）。
 */
function readMenuTitles(menu: Menu, doc: Document | null): string[] {
	const holder = menu as Menu & { dom?: HTMLElement };
	const root = holder.dom ?? (doc === null ? null : queryAll<HTMLElement>(doc, '.menu').pop() ?? null);
	if (!isQueryable(root)) return [];

	return queryAll(root, '.menu-item')
		.filter(element => !isOwnElement(element))
		.map(element => (element.querySelector('.menu-item-title')?.textContent ?? '').trim())
		.filter(title => title.length > 0 && !isOwnTitle(title));
}

/** 这个对象像个能查子元素的 DOM 根吗（用 `in` 判断，免得直接访问被标 deprecated 的原生成员） */
function isQueryable(root: unknown): root is Element {
	if (root === null || root === undefined || typeof root !== 'object') return false;
	return 'findAll' in root || 'querySelectorAll' in root;
}

/**
 * 查元素：优先用 Obsidian 的 `findAll`（原生 `querySelectorAll` 在这套类型下被标了 deprecated），
 * 没有就退回 `querySelectorAll` —— 测试里的替身 DOM 只实现后者。
 */
function queryAll<T extends Element>(root: Element | Document, selector: string): T[] {
	const withFindAll = root as unknown as { findAll?: (selector: string) => T[] };
	if (typeof withFindAll.findAll === 'function') return withFindAll.findAll(selector);
	const withQuery = root as unknown as { querySelectorAll?: (selector: string) => ArrayLike<T> };
	return withQuery.querySelectorAll ? Array.from(withQuery.querySelectorAll(selector)) : [];
}

/** 当前文档（Node 里执行测试时没有 `document`，返回 null 就行） */
function currentDocument(): Document | null {
	return typeof document === 'undefined' ? null : document;
}

/**
 * 菜单的 DOM 根：优先用菜单自己的 `dom`（Obsidian 有，但没写进类型定义）；
 * 拿不到就退回到"文档里最后一个 `.menu`"。
 */
function menuRoot(menu: Menu, doc: Document | null): HTMLElement | null {
	const holder = menu as Menu & { dom?: HTMLElement };
	if (holder.dom !== undefined && holder.dom !== null) return holder.dom;
	if (doc === null) return null;

	const menus = queryAll<HTMLElement>(doc, '.menu');
	return menus.length > 0 ? (menus[menus.length - 1] as HTMLElement) : null;
}

/** 一个菜单项元素的标题（去掉二级菜单那个 › 记号） */
function menuItemTitle(element: Element): string {
	const text = (element.querySelector('.menu-item-title')?.textContent ?? '').trim();
	return text.replace(/\s*›$/, '');
}

/**
 * 把本插件添加的项移到菜单最前面。
 *
 * `addItem` 只能向后追加，而 Obsidian 自身的项已经先添加，因此顺序只能在显示之后通过 DOM 重排。
 * 这一步紧随 `show*` 执行（同一任务内完成，浏览器尚未绘制），用户看不到位置变化。
 *
 * @param ownTitles 本插件菜单项的标题（按目标显示顺序给出）
 */
export function moveOwnItemsFirst(menu: Menu, ownTitles: string[], doc: Document | null): void {
	if (ownTitles.length === 0) return;
	const root = menuRoot(menu, doc);
	if (!root) return;

	const items = queryAll(root, '.menu-item');
	const ownMarked = items.filter(item => isOwnElement(item));
	const claimed = new Set<Element>();
	const ordered: Element[] = [];
	for (const title of ownTitles) {
		const matches = (item: Element) => menuItemTitle(item) === title;
		const marked = ownMarked.find(item => !claimed.has(item) && matches(item));
		const match = marked ?? items.find(item => !claimed.has(item) && matches(item));
		if (!match) continue;
		claimed.add(match);
		ordered.push(match);
	}
	if (ordered.length === 0) return;

	// 倒着 prepend：最终顺序就是 ownTitles 的顺序
	for (const item of [...ordered].reverse()) root.prepend(item);
}

/**
 * 本轮右键记录中每份菜单出现过的标题（原型层记录，包含被隐藏名单拦截的项）。
 *
 * 用途：实例层（`publish`）补读 DOM 时，被 `addItem` 立即拦截的项不在 DOM 中（隐藏即由此生效），
 * 仅读取 DOM 会漏掉这些项；从 DOM 中移除的项同理，移除前也记录一条。
 * 漏掉一项会导致管理面板缺少一个开关，用户关闭的项无法重新打开（2026-09 的 bug：文件夹菜单的「删除」，
 * 用户原话"关掉的选项就不显示了，也就是永远打不开了"）。
 *
 * 每次开始新一轮右键记录时换一张新表（与 `buffers` 同步清空），WeakMap 随菜单对象回收，无需清理。
 */
let seenEntries = new WeakMap<object, DetectedMenuItem[]>();

/** 标题 → 来源（同一份菜单里用来补 DOM 项的来源） */
let titleSources = new WeakMap<object, Map<string, MenuSource>>();

/** 这份菜单这一轮里出现过哪些标题（DOM 里读不到的那些要靠它补回来） */
export function seenMenuItemTitles(menu: Menu): string[] {
	return [...(seenEntries.get(menu as object) ?? [])].map(entry => entry.title);
}

/** 这份菜单这一轮里出现过的项与来源（副本） */
function seenMenuItemEntries(menu: object): DetectedMenuItem[] {
	return [...(seenEntries.get(menu) ?? [])].map(entry => ({ title: entry.title, source: entry.source }));
}

/** 记一条"这份菜单里出现过它"（我们自己的项不算，调用方已经滤过） */
function rememberMenuEntry(menu: object, entry: DetectedMenuItem): void {
	const text = entry.title.trim();
	if (text === '') return;

	const list = seenEntries.get(menu);
	const normalized: DetectedMenuItem = { title: text, source: entry.source };
	if (list === undefined) seenEntries.set(menu, [normalized]);
	else if (!list.some(item => item.title === text)) list.push(normalized);
}

/** 记下标题对应的来源（同一标题只保留首次记录） */
function rememberTitleSource(menu: object, title: string, source: MenuSource): void {
	const text = title.trim();
	if (text === '') return;
	let map = titleSources.get(menu);
	if (map === undefined) {
		map = new Map();
		titleSources.set(menu, map);
	}
	if (!map.has(text)) map.set(text, source);
}

/** 读取某个标题在本轮菜单里的来源 */
function titleSourceFor(menu: object, title: string): MenuSource {
	return titleSources.get(menu)?.get(title.trim()) ?? UNKNOWN_SOURCE;
}

/**
 * 把隐藏名单里的项从已显示的菜单中移除。
 *
 * 在 `addItem` 时过滤只对经过该方法的项有效；部分项在事件交到本插件之前就已添加
 * （编辑器菜单的格式 / 段落设置等），无法在添加阶段过滤。因此在菜单显示之后
 * 按标题移除对应 DOM，用户就看不到这些项。
 *
 * 分隔线不处理：最多保留一条分隔线，比误删原生项更安全。
 */
export function removeHiddenItems(
	menu: Menu,
	scope: MenuScope,
	hidden: HiddenItems,
	ownTitles: string[],
	doc: Document | null
): void {
	const root = menuRoot(menu, doc);
	if (!root) return;

	for (const item of queryAll(root, '.menu-item')) {
		if (isOwnElement(item)) continue;
		const title = menuItemTitle(item);
		if (title === '' || isOwnTitle(title) || ownTitles.includes(title)) continue;
		if (!isHiddenItem(scope, title, hidden)) continue;
		rememberMenuEntry(menu as unknown as object, { title, source: titleSourceFor(menu as unknown as object, title) });
		item.remove();
	}
}

/**
 * 观察 Obsidian 通过 `editor-menu` / `file-menu` 事件传入的菜单实例。
 *
 * 原型补丁（`installMenuInjector`）只对与插件使用同一个 `Menu` 类的菜单有效；
 * Obsidian 创建的编辑器菜单不一定使用该类，表现是笔记菜单一直读不到项目
 * （2026-09 的 bug：图片菜单与文件夹菜单正常，笔记菜单为空）。事件传入的是菜单实例，
 * 在实例上补充一层处理即可不依赖具体菜单类：
 *
 * - `addItem`：记录之后添加的项，并按名单过滤（事件之前已添加的项无法在此拦截，由下一项处理）；
 * - `showAtMouseEvent` / `showAtPosition`：确认菜单显示后，从菜单 DOM 补读项目、
 *   移除隐藏名单中的项，并把本插件的项移到最前面。
 *
 * @param options.ownTitles 未经过 `addItem` 路径的本插件菜单项（用于补充识别）
 */
export function observeMenuInstance(
	menu: Menu,
	options: {
		scope: MenuScope;
		getSettings: () => ImageTransferSettings;
		onDetected: (scope: MenuScope, items: string[], entries?: DetectedMenuItem[]) => void;
		ownTitles?: string[];
		ownPluginId?: string;
		resolveSource?: (stack: string | undefined) => MenuSource;
	}
): void {
	const instance = menu as Menu & {
		addItem?: (builder: (item: MenuItem) => unknown) => Menu;
		showAtMouseEvent?: (evt: MouseEvent) => Menu;
		showAtPosition?: (position: { x: number; y: number }, doc?: Document) => Menu;
		__noteTidyObserved?: boolean;
	};
	if (instance.__noteTidyObserved === true) return;
	instance.__noteTidyObserved = true;

	const resolveSource = options.resolveSource
		?? ((stack: string | undefined) => sourceFromStack(stack, options.ownPluginId ?? ''));
	const collected: DetectedMenuItem[] = [];
	const ownTitles: string[] = [...(options.ownTitles ?? [])];
	const record = (title: string | null | undefined, source: MenuSource): void => {
		const text = (title ?? '').trim();
		if (text === '' || isOwnTitle(text) || collected.some(item => item.title === text)) return;
		collected.push({ title: text, source });
	};

	const originalAddItem = instance.addItem;
	if (typeof originalAddItem === 'function') {
		instance.addItem = function (this: Menu, builder: (item: MenuItem) => unknown): Menu {
			// 我们自己的项：记下顺序（排序用），照旧只管放行
			if (isOwnMenuItem(builder)) {
				const own = probeMenuItemTitle(builder);
				if (own !== null && !ownTitles.includes(own)) ownTitles.push(own);
				return originalAddItem.call(this, builder);
			}

			const title = probeMenuItemTitle(builder);
			const source = title === null ? UNKNOWN_SOURCE : resolveSource(captureStack());
			record(title, source);
			if (title !== null) {
				rememberMenuEntry(this as unknown as object, { title, source });
				rememberTitleSource(this as unknown as object, title, source);
			}

			const hidden: HiddenItems = parseHiddenItems(options.getSettings().menuHiddenItems);
			if (title !== null && !isOwnTitle(title) && isHiddenItem(options.scope, title, hidden)) {
				return this;
			}
			return originalAddItem.call(this, builder);
		};
	}

	const publish = (doc: Document | null): void => {
		// 事件之前就加好的项枚举不到，从菜单 DOM 里补读；顺序按用户看到的来（DOM 顺序优先）。
		// 被隐藏名单拦截 / 移除的项 DOM 里没有，从"这一轮记下的项"里补回来 ——
		// 少了这些对象，面板上就再也找不到那个开关（见 seenMenuItemTitles）。
		const remembered = [...seenMenuItemEntries(menu as unknown as object), ...collected];
		const known = new Map<string, DetectedMenuItem>();
		for (const entry of remembered) {
			if (!known.has(entry.title)) known.set(entry.title, entry);
		}

		const merged: DetectedMenuItem[] = [];
		const mergedTitles = new Set<string>();
		const push = (entry: DetectedMenuItem): void => {
			if (entry.title === '' || mergedTitles.has(entry.title) || isOwnTitle(entry.title)) return;
			mergedTitles.add(entry.title);
			merged.push(entry);
		};
		for (const title of readMenuTitles(menu, doc)) {
			push(known.get(title) ?? { title, source: titleSourceFor(menu as unknown as object, title) });
		}
		for (const entry of remembered) push(entry);
		collected.splice(0, collected.length, ...merged);

		// 先移除隐藏名单里的项，再排序、再报检测结果（报告的仍是"这个菜单里本来有哪些项"）
		removeHiddenItems(menu, options.scope, parseHiddenItems(options.getSettings().menuHiddenItems), ownTitles, doc);
		moveOwnItemsFirst(menu, ownTitles, doc);
		options.onDetected(options.scope, collected.map(item => item.title), [...collected]);
	};

	const wrapShow = (key: 'showAtMouseEvent' | 'showAtPosition'): void => {
		const original = instance[key];
		if (typeof original !== 'function') return;
		(instance as unknown as Record<string, unknown>)[key] = function (this: Menu, ...args: unknown[]): unknown {
			const result = (original as (...callArgs: unknown[]) => unknown).apply(this, args);
			// 菜单 DOM 在显示时创建：等本轮同步流程结束后再读取与排序
			const doc = (args[0] as { ownerDocument?: Document } | undefined)?.ownerDocument ?? currentDocument();
			queueMicrotask(() => publish(doc));
			return result;
		};
	};
	wrapShow('showAtMouseEvent');
	wrapShow('showAtPosition');
}

/**
 * 接一层 `menuClass.prototype`（正式用法是 `Menu`；测试里传替身）。
 *
 * @returns 装上返回 true；已经装过（或类不对）返回 false
 */
export function installMenuInjector(menuClass: typeof Menu, options: MenuInjectorOptions): boolean {
	const proto = menuClass.prototype as unknown as {
		addItem: (this: Menu, builder: (item: MenuItem) => unknown) => Menu;
		setSectionSubmenu?: (this: Menu, section: string, config: { title?: unknown; icon?: unknown }) => unknown;
		showAtMouseEvent: (this: Menu, evt: MouseEvent) => Menu;
		showAtPosition: (this: Menu, position: { x: number; y: number }, direct?: boolean) => Menu;
		__noteTidyInjector?: boolean;
	};
	const originalAddItem = proto.addItem;
	const originalShowAtMouseEvent = proto.showAtMouseEvent;
	const originalShowAtPosition = proto.showAtPosition;
	const originalSetSectionSubmenu = proto.setSectionSubmenu;
	if (typeof originalAddItem !== 'function' || proto.__noteTidyInjector === true) return false;

	const resolveSource = options.resolveSource
		?? ((stack: string | undefined) => sourceFromStack(stack, options.ownPluginId ?? ''));

	// 每次开始一轮右键记录都清空上一轮状态（依据上下文对象本身：记录右键时每次都新建一个上下文对象）
	let currentArmed: ArmedMenu | null = null;
	/** 右键记录编号：每次开始新一轮 +1，用于判断菜单对象上的记号是否属于本轮 */
	let armId = 0;
	/**
	 * 这一轮里**每份菜单各自**记一份清单；只有"真的要显示的那份清单"才算数。
	 *
	 * 不能只处理"第一份菜单"：Obsidian 的编辑器菜单带二级菜单（格式 / 块类型那一套：
	 * 正文、1 级标题…、引用、任务列表、表格、脚注、标注），而二级菜单可能比主菜单**先**建 ——
	 * 判断错了就会把二级菜单的项当成"笔记菜单里有什么"（2026-09 的 bug）。
	 */
	let buffers = new Map<MarkedMenu, DetectedMenuItem[]>();
	/** 本轮最后创建的菜单（某条路径未经过 show* 时使用它：主菜单通常最后创建） */
	let lastMenu: MarkedMenu | null = null;
	/** 将要显示的菜单包含哪些项（管理面板读取这一份） */
	let detected: DetectedMenuItem[] = [];
	/** 本轮是否已经添加过本插件的项 */
	let surfaced = false;
	/** 补充处理只安排一次（见 addItem 末尾） */
	let fallbackScheduled = false;
	/**
	 * 最近一次右键记录的作用域（上下文清除后仍保留）。
	 *
	 * 二级菜单在此之后才弹出，此时右键上下文已经清除；按这个沿用的作用域过滤，
	 * 同一右键菜单里展开的二级菜单也能生效（2026-09：文本格式 / 段落设置无法关闭）。
	 */
	let lastScope: MenuScope | null = null;
	let lastScopeAt = 0;
	/** 最近一次作用域的沿用时长：超过该时间视为与刚才的右键无关 */
	const STICKY_SCOPE_MS = 30_000;

	/** 当前用于过滤菜单项的作用域（右键记录期间使用当前上下文，否则使用沿用中的最近作用域） */
	const activeScope = (): MenuScope | null => {
		if (currentArmed !== null) return currentArmed.scope;
		if (lastScope !== null && Date.now() - lastScopeAt < STICKY_SCOPE_MS) return lastScope;
		return null;
	};

	/** 按隐藏名单移除不应出现的项（addItem 阶段已过滤的项不会进入 DOM，这里处理其余项） */
	const dropHidden = (menu: MarkedMenu, ownTitles: string[], doc: Document | null): void => {
		const scope = activeScope();
		if (scope === null) return;
		removeHiddenItems(menu, scope, parseHiddenItems(options.getSettings().menuHiddenItems), ownTitles, doc);
	};

	/** 开始一轮新的右键记录：清空上一轮各份菜单的清单与来源记录 */
	const beginArm = (armed: ArmedMenu): void => {
		if (armed === currentArmed) return;
		currentArmed = armed;
		armId++;
		buffers = new Map();
		seenEntries = new WeakMap();
		titleSources = new WeakMap();
		lastMenu = null;
		surfaced = false;
		fallbackScheduled = false;
	};

	/** 把本插件的项添加到这份菜单（每轮只添加一次，且只添加到将要显示的菜单）；返回添加的标题 */
	const surface = (menu: MarkedMenu, id: number | undefined): string[] => {
		if (id === undefined || id !== armId || surfaced) return [];
		const armed = currentArmed;
		if (armed === null) return [];
		surfaced = true;

		// 用户只看到这一份菜单，检测结果按它记录
		detected = buffers.get(menu) ?? [];
		options.onDetected?.(armed.scope, detected.map(item => item.title), [...detected]);
		return options.onShow?.(menu, armed, detected.map(item => item.title)) ?? [];
	};

	proto.addItem = function (this: Menu, builder: (item: MenuItem) => unknown): Menu {
		const armed = options.isArmed();
		if (armed === null) return originalAddItem.call(this, builder);
		// 我们自己的项：原样放行（不过滤、不记录）—— 它只受自己的开关控制
		if (isOwnMenuItem(builder)) return originalAddItem.call(this, builder);

		beginArm(armed);
		lastScope = armed.scope;
		lastScopeAt = Date.now();

		// 本轮见过的菜单都记录编号：最后显示的菜单才是本次右键的菜单
		const menu = this as MarkedMenu;
		if (menu[ARM_MARK] !== armId) menu[ARM_MARK] = armId;
		lastMenu = menu;

		const title = probeMenuItemTitle(builder);
		if (title !== null) {
			const source = resolveSource(captureStack());
			const entry: DetectedMenuItem = { title, source };
			// 记录在菜单对象上（包含随后会被隐藏名单拦截的项）：实例层补读 DOM 时需要合并这些项
			rememberMenuEntry(menu, entry);
			rememberTitleSource(menu, title, source);
			const list = buffers.get(menu);
			if (list) list.push(entry);
			else buffers.set(menu, [entry]);
		}

		// 设置中关闭的项：不添加到菜单（`addItem` 返回菜单本身，跳过不影响调用方）
		const hidden: HiddenItems = parseHiddenItems(options.getSettings().menuHiddenItems);
		if (title !== null && isHiddenItem(armed.scope, title, hidden)) return this;

		const added = originalAddItem.call(this, builder);

		// 补充处理：某条路径未经过 show* 时，在菜单建完后的微任务里处理最后一份菜单
		if (!fallbackScheduled) {
			fallbackScheduled = true;
			queueMicrotask(() => {
				if (!lastMenu) return;
				const ownTitles = surface(lastMenu, lastMenu[ARM_MARK]);
				dropHidden(lastMenu, ownTitles, currentDocument());
				moveOwnItemsFirst(lastMenu, ownTitles, currentDocument());
			});
		}

		return added;
	};

	proto.showAtMouseEvent = function (this: Menu, evt: MouseEvent): Menu {
		const menu = this as MarkedMenu;
		const ownTitles = surface(menu, menu[ARM_MARK]);
		const result = originalShowAtMouseEvent.call(this, evt);
		const doc = (evt as { view?: Window } | undefined)?.view?.document ?? currentDocument();
		dropHidden(menu, ownTitles, doc);
		moveOwnItemsFirst(menu, ownTitles, doc);
		return result;
	};

	proto.showAtPosition = function (this: Menu, position: { x: number; y: number }, direct?: boolean): Menu {
		const menu = this as MarkedMenu;
		const ownTitles = surface(menu, menu[ARM_MARK]);
		const result = originalShowAtPosition.call(this, position, direct);
		dropHidden(menu, ownTitles, currentDocument());
		moveOwnItemsFirst(menu, ownTitles, currentDocument());
		return result;
	};

	// 子菜单容器（Obsidian 的"段落设置""插入"等）在 sort() 时直接创建菜单项，不经过 addItem；
	// 在配置子菜单的那一刻记下标题与来源，管理面板读到这些标题时才能显示来源分组
	if (typeof originalSetSectionSubmenu === 'function') {
		proto.setSectionSubmenu = function (
			this: Menu,
			section: string,
			config: { title?: unknown; icon?: unknown }
		): unknown {
			const armed = options.isArmed();
			const title = typeof config?.title === 'string' ? config.title.trim() : '';
			if (armed !== null && title !== '') {
				beginArm(armed);
				lastScope = armed.scope;
				lastScopeAt = Date.now();
				rememberTitleSource(this as unknown as object, title, resolveSource(captureStack()));
			}
			return originalSetSectionSubmenu.call(this, section, config);
		};
	}

	options.onCleanup?.(() => {
		proto.addItem = originalAddItem;
		proto.showAtMouseEvent = originalShowAtMouseEvent;
		proto.showAtPosition = originalShowAtPosition;
		if (typeof originalSetSectionSubmenu === 'function') proto.setSectionSubmenu = originalSetSectionSubmenu;
		delete proto.__noteTidyInjector;
	});
	proto.__noteTidyInjector = true;
	return true;
}

/**
 * 用替身执行一次菜单项的构建函数，仅用于读取它的标题。
 *
 * `Menu.addItem(cb)` 先添加菜单项，再由 `cb` 配置它；如果要在添加之前判断是否应添加，
 * 必须先取得标题。替身是一个 Proxy：`setTitle` 记录标题，其余方法为空操作并继续返回自身，
 * 因此 `item.setTitle(…).setIcon(…).onClick(…)` 这种链式写法可以正常执行。
 */
export function probeMenuItemTitle(builder: (item: MenuItem) => unknown): string | null {
	let title: string | null = null;
	const probe: unknown = new Proxy({}, {
		get: (_target, prop) => {
			if (prop === 'setTitle') {
				return (value: string | DocumentFragment) => {
					title = typeof value === 'string' ? value : value.textContent;
					return probe;
				};
			}
			return () => probe;
		},
	});

	try {
		builder(probe as MenuItem);
	} catch {
		// 部分构建函数会读取属性或调用其他方法，替身无法处理时放弃：取不到标题就不做隐藏判断
		return null;
	}
	return title;
}
