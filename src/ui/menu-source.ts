/**
 * 右键菜单项的来源识别（纯函数，不依赖 Obsidian）。
 *
 * Obsidian 的菜单接口不提供菜单项的来源信息。社区插件都以 `plugin:<id>` 作为源码地址加载，
 * 因此创建菜单项时读取一次调用栈，即可从 `plugin:` 帧提取插件 ID；没有这个帧的项来自
 * Obsidian 自身。来源用于管理面板按插件分组显示，以及把命令归到对应插件名下。
 */

/** 一条菜单项的来源 */
export type MenuSource =
	| { kind: 'obsidian' }
	| { kind: 'plugin'; id: string }
	| { kind: 'unknown' };

/** 管理面板里显示的一条检测结果 */
export interface DetectedMenuItem {
	title: string;
	source: MenuSource;
}

/** 无法判断来源时的占位值 */
export const UNKNOWN_SOURCE: MenuSource = { kind: 'unknown' };

/** Obsidian 原生项 */
export const OBSIDIAN_SOURCE: MenuSource = { kind: 'obsidian' };

/** 由插件添加的项 */
export function pluginSource(id: string): MenuSource {
	return { kind: 'plugin', id };
}

/**
 * 从调用栈解析来源。
 *
 * Obsidian 以 `window.eval("...//# sourceURL=plugin:<encodeURIComponent(id)>")` 加载插件，
 * 调用栈里的插件帧形如 `at eval (plugin:note-tidy:1:1)`。第一个命中 `plugin:` 且不是
 * 本插件 ID 的帧就是添加菜单项的插件（本插件的注入层也在这条调用栈里）；一个都没有时
 * 视为 Obsidian 原生；无法获取调用栈时记为未知。
 */
export function sourceFromStack(stack: string | undefined, ownPluginId = ''): MenuSource {
	if (typeof stack !== 'string' || stack.trim() === '') return UNKNOWN_SOURCE;

	for (const line of stack.split('\n')) {
		const match = /plugin:([^\s:()]+)/.exec(line);
		if (!match) continue;
		const raw = match[1] ?? '';
		let id = raw;
		try {
			id = decodeURIComponent(raw);
		} catch {
			// 保留原始字符串：来源分组仍然可用
		}
		if (id === '') continue;
		if (id === ownPluginId) continue;
		return pluginSource(id);
	}
	return OBSIDIAN_SOURCE;
}

/** 读取一条命令的插件前缀（Obsidian 的命令 ID 形如 `plugin-id:action`） */
export function pluginIdFromCommandId(commandId: string): string {
	const index = commandId.indexOf(':');
	return index > 0 ? commandId.slice(0, index) : commandId;
}

/**
 * 判断一条命令的来源。
 *
 * 社区插件的命令 ID 以插件 ID 开头，且该插件在 `pluginNames` 里有登记；
 * 其余能在命令注册表里查到的命令来自 Obsidian 原生。命令已经不存在且前缀也查不到时记为未知。
 */
export function sourceOfCommand(
	commandId: string,
	pluginNames: Record<string, string>,
	ownPluginId = '',
	exists = true
): MenuSource {
	const prefix = pluginIdFromCommandId(commandId);
	if (prefix !== '' && (prefix === ownPluginId || Object.prototype.hasOwnProperty.call(pluginNames, prefix))) {
		return pluginSource(prefix);
	}
	return exists ? OBSIDIAN_SOURCE : UNKNOWN_SOURCE;
}

/** 来源分组用的稳定键 */
export function menuSourceKey(source: MenuSource): string {
	if (source.kind === 'obsidian') return 'obsidian';
	if (source.kind === 'unknown') return 'unknown';
	return `plugin:${source.id}`;
}

/** 来源分组标题：插件名、本插件标记或 Obsidian 原生 */
export function menuSourceLabel(
	source: MenuSource,
	pluginNames: Record<string, string>,
	ownPluginId = ''
): string {
	if (source.kind === 'obsidian') return 'Obsidian 原生';
	if (source.kind === 'unknown') return '来源未知';
	if (source.id === ownPluginId) {
		const name = pluginNames[source.id] ?? source.id;
		return name === '' ? '本插件' : `${name}（本插件）`;
	}
	const name = pluginNames[source.id] ?? source.id;
	return name === '' ? '来源未知' : name;
}

/** 分组排序：本插件、Obsidian 原生、其他插件、未知来源 */
export function sourceSortRank(source: MenuSource, ownPluginId = ''): number {
	if (source.kind === 'plugin' && source.id === ownPluginId) return 0;
	if (source.kind === 'obsidian') return 1;
	if (source.kind === 'plugin') return 2;
	return 3;
}
