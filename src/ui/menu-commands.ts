import { MENU_SCOPES, MENU_SCOPE_LABELS, scopeFromLabel } from './menu-hidden';
import type { MenuScope } from './menu-hidden';
import {
	menuSourceKey,
	menuSourceLabel,
	sourceOfCommand,
	sourceSortRank,
} from './menu-source';
import type { MenuSource } from './menu-source';

/**
 * 追加到右键菜单的命令（纯函数，不依赖 Obsidian）。
 *
 * 设置中的保存格式与隐藏名单相同：每行 `作用域：命令 ID`，作用域写 图片 / 笔记 / 文件夹
 * （英文 key 也支持）；未写作用域时按图片处理。命令 ID 本身含冒号，只将第一个冒号前的
 * 内容作为作用域前缀。
 */

/** 三个菜单各自追加的命令 ID（按菜单里的显示顺序） */
export type AddedCommands = Record<MenuScope, string[]>;

export function emptyAddedCommands(): AddedCommands {
	return { image: [], note: [], folder: [] };
}

/** 解析设置里的命令清单 */
export function parseAddedCommands(raw: string): AddedCommands {
	const added = emptyAddedCommands();

	for (const line of raw.split('\n')) {
		const text = line.trim();
		if (text === '') continue;

		// `图片：`（冒号后没有命令 ID）就是一条空记录，直接丢弃
		const emptyScoped = /^([^:：]{1,10})\s*[:：]\s*$/.exec(text);
		if (emptyScoped && scopeFromLabel(emptyScoped[1] ?? '') !== null) continue;

		const match = /^([^:：]{1,10})\s*[:：]\s*(.+)$/.exec(text);
		const scope = match ? scopeFromLabel(match[1] ?? '') : null;
		const commandId = (scope ? match?.[2] ?? '' : text).trim();
		if (commandId === '') continue;

		const target = scope ?? 'image';
		if (!added[target].includes(commandId)) added[target].push(commandId);
	}

	return added;
}

/** 生成设置里的命令清单（只写有内容的菜单） */
export function serializeAddedCommands(added: AddedCommands): string {
	const lines: string[] = [];
	for (const scope of MENU_SCOPES) {
		for (const commandId of added[scope]) {
			lines.push(`${MENU_SCOPE_LABELS[scope]}：${commandId}`);
		}
	}
	return lines.join('\n');
}

/** 增加或移除一条命令（按作用域） */
export function withAddedCommand(
	added: AddedCommands,
	scope: MenuScope,
	commandId: string,
	add: boolean
): AddedCommands {
	const key = commandId.trim();
	const current = added[scope].filter(item => item.trim() !== key);
	return { ...added, [scope]: add ? [...current, key] : current };
}

/** 命令面板里用到的两项回调（命令本身可以带图标与可用性检查） */
export interface MenuCommandInfo {
	id: string;
	name: string;
	icon?: string;
	checkCallback?: (checking: boolean) => boolean | void;
	callback?: () => unknown;
}

/** 命令注册表的只读视图（面板与菜单注入共用） */
export interface CommandRegistryView {
	ownPluginId: string;
	pluginNames: Record<string, string>;
	list(): MenuCommandInfo[];
	find(id: string): MenuCommandInfo | undefined;
	execute(id: string): void;
	isAvailable(command: MenuCommandInfo): boolean;
}

interface AppShape {
	commands?: {
		commands?: Record<string, unknown>;
		executeCommandById?: (id: string) => unknown;
	};
	plugins?: {
		manifests?: Record<string, { name?: string } | undefined>;
	};
}

/** 从 Obsidian 应用对象取插件 ID → 显示名（含未启用的插件，已安装即可） */
export function pluginNamesFromApp(app: unknown): Record<string, string> {
	const names: Record<string, string> = {};
	const manifests = (app as AppShape | null | undefined)?.plugins?.manifests;
	if (!manifests) return names;

	for (const [id, manifest] of Object.entries(manifests)) {
		if (id === '') continue;
		const name = typeof manifest?.name === 'string' ? manifest.name.trim() : '';
		names[id] = name === '' ? id : name;
	}
	return names;
}

function toCommandInfo(key: string, raw: unknown): MenuCommandInfo | undefined {
	if (raw === null || typeof raw !== 'object') return undefined;
	const record = raw as Record<string, unknown>;
	const id = typeof record.id === 'string' && record.id !== '' ? record.id : key;
	const name = typeof record.name === 'string' ? record.name.trim() : '';
	if (id === '' || name === '') return undefined;

	return {
		id,
		name,
		icon: typeof record.icon === 'string' && record.icon !== '' ? record.icon : undefined,
		checkCallback: typeof record.checkCallback === 'function'
			? record.checkCallback as (checking: boolean) => boolean | void
			: undefined,
		callback: typeof record.callback === 'function'
			? record.callback as () => unknown
			: undefined,
	};
}

/** 命令在当前上下文是否可用；检查回调抛错时按不可用处理 */
export function commandIsAvailable(command: MenuCommandInfo): boolean {
	if (typeof command.checkCallback !== 'function') return true;
	try {
		return command.checkCallback(true) === true;
	} catch {
		return false;
	}
}

/** 把 `app.commands` 包装成面板与菜单注入使用的视图 */
export function createCommandRegistry(app: unknown, ownPluginId: string): CommandRegistryView {
	const shape = app as AppShape | null | undefined;
	const rawCommands = shape?.commands?.commands ?? {};
	const pluginNames = pluginNamesFromApp(app);

	const normalize = (id: string): MenuCommandInfo | undefined => toCommandInfo(id, rawCommands[id]);

	return {
		ownPluginId,
		pluginNames,
		list(): MenuCommandInfo[] {
			const commands: MenuCommandInfo[] = [];
			for (const [key, raw] of Object.entries(rawCommands)) {
				const command = toCommandInfo(key, raw);
				if (command) commands.push(command);
			}
			commands.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
			return commands;
		},
		find(id: string): MenuCommandInfo | undefined {
			return normalize(id.trim());
		},
		execute(id: string): void {
			const registry = shape?.commands;
			if (typeof registry?.executeCommandById === 'function') {
				registry.executeCommandById(id);
				return;
			}
			const command = normalize(id);
			if (!command) return;
			if (typeof command.checkCallback === 'function') {
				command.checkCallback(false);
				return;
			}
			command.callback?.();
		},
		isAvailable: commandIsAvailable,
	};
}

/** 命令选择面板里的一条命令 */
export interface CommandChoice {
	id: string;
	name: string;
	source: MenuSource;
	sourceLabel: string;
}

/** 命令选择面板里的来源分组 */
export interface CommandGroup {
	sourceKey: string;
	sourceLabel: string;
	commands: CommandChoice[];
}

export interface CommandPickerModel {
	groups: CommandGroup[];
	/** 当前菜单里尚未添加的命令总数 */
	total: number;
	/** 搜索后剩余的命令数 */
	matched: number;
	/** 是否正在按关键词过滤 */
	filtered: boolean;
}

/** 搜索词按空白拆成多个词，要求每个词都出现在候选文字里 */
export function matchesSearchTokens(query: string, parts: string[]): boolean {
	const tokens = query.trim().toLowerCase().split(/\s+/).filter(token => token !== '');
	if (tokens.length === 0) return true;
	const haystack = parts.join(' ').toLowerCase();
	return tokens.every(token => haystack.includes(token));
}

/** 为命令选择面板生成按来源分组、带搜索过滤的清单 */
export function buildCommandPickerGroups(options: {
	commands: MenuCommandInfo[];
	added: AddedCommands;
	scope: MenuScope;
	pluginNames: Record<string, string>;
	ownPluginId: string;
	query: string;
}): CommandPickerModel {
	const taken = new Set(options.added[options.scope].map(id => id.trim()));
	const choices: CommandChoice[] = [];

	for (const command of options.commands) {
		const id = command.id.trim();
		if (id === '' || command.name.trim() === '' || taken.has(id)) continue;
		const source = sourceOfCommand(id, options.pluginNames, options.ownPluginId, true);
		const sourceLabel = menuSourceLabel(source, options.pluginNames, options.ownPluginId);
		if (!matchesSearchTokens(options.query, [command.name, sourceLabel, id])) continue;
		choices.push({ id, name: command.name, source, sourceLabel });
	}

	const groupsByKey = new Map<string, CommandGroup>();
	for (const choice of choices) {
		const key = menuSourceKey(choice.source);
		const group = groupsByKey.get(key);
		if (group) group.commands.push(choice);
		else groupsByKey.set(key, { sourceKey: key, sourceLabel: choice.sourceLabel, commands: [choice] });
	}

	const groups = [...groupsByKey.values()].sort((left, right) => compareGroups(left, right, options.ownPluginId));
	for (const group of groups) {
		group.commands.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : left.id < right.id ? -1 : 1));
	}

	const total = countAddable(options.commands, taken);
	return { groups, total, matched: choices.length, filtered: options.query.trim() !== '' };
}

function countAddable(commands: MenuCommandInfo[], taken: Set<string>): number {
	const seen = new Set<string>();
	for (const command of commands) {
		const id = command.id.trim();
		if (id === '' || command.name.trim() === '' || taken.has(id)) continue;
		seen.add(id);
	}
	return seen.size;
}

function compareGroups(left: CommandGroup, right: CommandGroup, ownPluginId: string): number {
	const leftSource = left.commands[0]?.source ?? { kind: 'unknown' as const };
	const rightSource = right.commands[0]?.source ?? { kind: 'unknown' as const };
	const rankDiff = sourceSortRank(leftSource, ownPluginId) - sourceSortRank(rightSource, ownPluginId);
	if (rankDiff !== 0) return rankDiff;
	if (left.sourceLabel !== right.sourceLabel) return left.sourceLabel < right.sourceLabel ? -1 : 1;
	return left.sourceKey < right.sourceKey ? -1 : 1;
}

/** 一条已添加但可能缺失的命令（面板分组用） */
export interface AddedCommandInfo {
	id: string;
	title: string;
	source: MenuSource;
	missing: boolean;
	available: boolean;
}

/** 解析某个菜单里已添加的命令；命令不存在时保留一条不可用记录，供面板移除 */
export function resolveAddedCommands(options: {
	addedIds: string[];
	commands: MenuCommandInfo[];
	pluginNames: Record<string, string>;
	ownPluginId: string;
}): AddedCommandInfo[] {
	const byId = new Map(options.commands.map(command => [command.id, command]));

	return options.addedIds.map((rawId) => {
		const id = rawId.trim();
		const command = byId.get(id);
		const source = sourceOfCommand(id, options.pluginNames, options.ownPluginId, command !== undefined);
		if (!command) {
			return {
				id,
				title: `不可用：${id}`,
				source,
				missing: true,
				available: false,
			};
		}
		return {
			id,
			title: command.name,
			source,
			missing: false,
			available: commandIsAvailable(command),
		};
	});
}

/** 菜单条目在分组内的类型顺序：本插件自有项、追加的命令、检测到的项 */
export function menuEntryKindOrder(kind: 'own' | 'added' | 'detected'): number {
	if (kind === 'own') return 0;
	if (kind === 'added') return 1;
	return 2;
}


