import { menuItemsForPanel } from './menu-hidden';
import type { MenuScope } from './menu-hidden';
import { matchesSearchTokens, menuEntryKindOrder, resolveAddedCommands } from './menu-commands';
import type { MenuCommandInfo } from './menu-commands';
import {
	menuSourceKey,
	menuSourceLabel,
	pluginSource,
	sourceSortRank,
	UNKNOWN_SOURCE,
} from './menu-source';
import type { DetectedMenuItem, MenuSource } from './menu-source';

/**
 * 右键菜单管理面板的数据模型（纯函数，不依赖 Obsidian）。
 *
 * 每一层菜单把三类条目按来源分组：
 * - 本插件自带的菜单项（开关直接对应设置字段）；
 * - 追加的命令（来自任意插件或 Obsidian 原生，可移除）；
 * - 最近一次检测到的菜单项（含已隐藏的记录，开关控制显示）。
 *
 * 来源分组标题显示插件名、本插件标记或「Obsidian 原生」；搜索按标题、说明与来源名称过滤。
 */

/** 面板输入：本插件在这一层的菜单项 */
export interface MenuPanelOwnItem {
	key: string;
	title: string;
	desc: string;
	enabled: boolean;
}

export interface MenuPanelInput {
	scope: MenuScope;
	ownItems: MenuPanelOwnItem[];
	addedIds: string[];
	detected: DetectedMenuItem[];
	hidden: string[];
	commands: MenuCommandInfo[];
	pluginNames: Record<string, string>;
	ownPluginId: string;
	query: string;
}

export interface MenuPanelEntry {
	kind: 'own' | 'added' | 'detected';
	/** 行内唯一键：自有项为 OwnItemKey，追加命令为命令 ID，检测项为标题 */
	key: string;
	title: string;
	desc: string;
	source: MenuSource;
	sourceLabel: string;
	/** 开关状态：自有项来自设置，检测项为"未隐藏" */
	enabled: boolean;
	/** 检测项是否在隐藏名单里 */
	hidden: boolean;
	/** 检测项是否出现在最近一次检测结果里 */
	detectedNow: boolean;
	/** 追加命令的命令 ID */
	commandId?: string;
	/** 追加的命令当前是否不可用（未找到或检查回调返回 false） */
	unavailable?: boolean;
}

export interface MenuPanelGroup {
	sourceKey: string;
	sourceLabel: string;
	entries: MenuPanelEntry[];
}

export interface MenuPanelModel {
	groups: MenuPanelGroup[];
	/** 当前菜单的条目总数（过滤前） */
	total: number;
	/** 按搜索词过滤后剩余的条目数 */
	matched: number;
	/** 最近一次检测与隐藏名单都为空（尚未在该菜单上右键过） */
	detectedEmpty: boolean;
	filtered: boolean;
}

/** 生成某一层菜单的面板数据：按来源分组、按关键词过滤 */
export function buildMenuPanel(input: MenuPanelInput): MenuPanelModel {
	const entries: MenuPanelEntry[] = [];

	const ownSource = pluginSource(input.ownPluginId);
	const ownSourceLabel = menuSourceLabel(ownSource, input.pluginNames, input.ownPluginId);
	for (const own of input.ownItems) {
		entries.push({
			kind: 'own',
			key: own.key,
			title: own.title,
			desc: own.desc,
			source: ownSource,
			sourceLabel: ownSourceLabel,
			enabled: own.enabled,
			hidden: false,
			detectedNow: false,
		});
	}

	const added = resolveAddedCommands({
		addedIds: input.addedIds,
		commands: input.commands,
		pluginNames: input.pluginNames,
		ownPluginId: input.ownPluginId,
	});
	for (const command of added) {
		const sourceLabel = menuSourceLabel(command.source, input.pluginNames, input.ownPluginId);
		let desc = '';
		if (command.missing) desc = '当前没有这条命令；可移除本项。';
		else if (!command.available) desc = '当前上下文中不可用。';
		entries.push({
			kind: 'added',
			key: `added:${command.id}`,
			title: command.title,
			desc,
			source: command.source,
			sourceLabel,
			enabled: true,
			hidden: false,
			detectedNow: false,
			commandId: command.id,
			unavailable: command.missing || !command.available,
		});
	}

	const detectedByTitle = new Map<string, DetectedMenuItem>();
	for (const item of input.detected) {
		const title = item.title.trim();
		if (title !== '' && !detectedByTitle.has(title)) detectedByTitle.set(title, item);
	}
	const hiddenSet = new Set(input.hidden.map(title => title.trim()).filter(title => title !== ''));
	const titles = menuItemsForPanel(
		input.detected.map(item => item.title),
		input.hidden
	);
	for (const title of titles) {
		const detected = detectedByTitle.get(title);
		const source = detected?.source ?? UNKNOWN_SOURCE;
		const hidden = hiddenSet.has(title);
		const detectedNow = detected !== undefined;
		let desc = '';
		if (hidden) {
			desc = detectedNow
				? '已隐藏，打开开关即可恢复。'
				: '已隐藏，最近一次没有检测到；打开开关即可恢复。';
		}
		entries.push({
			kind: 'detected',
			key: title,
			title,
			desc,
			source,
			sourceLabel: menuSourceLabel(source, input.pluginNames, input.ownPluginId),
			enabled: !hidden,
			hidden,
			detectedNow,
		});
	}

	const total = entries.length;
	const filteredEntries = input.query.trim() === ''
		? entries
		: entries.filter(entry => matchesSearchTokens(input.query, [entry.title, entry.desc, entry.sourceLabel]));

	const grouped = new Map<string, { group: MenuPanelGroup; firstIndex: number }>();
	filteredEntries.forEach((entry, index) => {
		const key = menuSourceKey(entry.source);
		const existing = grouped.get(key);
		if (existing) existing.group.entries.push(entry);
		else grouped.set(key, {
			group: { sourceKey: key, sourceLabel: entry.sourceLabel, entries: [entry] },
			firstIndex: index,
		});
	});

	const groups = [...grouped.values()]
		.sort((left, right) => {
			const leftSource = left.group.entries[0]?.source ?? UNKNOWN_SOURCE;
			const rightSource = right.group.entries[0]?.source ?? UNKNOWN_SOURCE;
			const rankDiff = sourceSortRank(leftSource, input.ownPluginId) - sourceSortRank(rightSource, input.ownPluginId);
			if (rankDiff !== 0) return rankDiff;
			if (left.group.sourceLabel !== right.group.sourceLabel) {
				return left.group.sourceLabel < right.group.sourceLabel ? -1 : 1;
			}
			if (left.group.sourceKey !== right.group.sourceKey) {
				return left.group.sourceKey < right.group.sourceKey ? -1 : 1;
			}
			return left.firstIndex - right.firstIndex;
		})
		.map(item => {
			const indexed = item.group.entries.map((entry, index) => ({ entry, index }));
			indexed.sort((left, right) => {
				const kindDiff = menuEntryKindOrder(left.entry.kind) - menuEntryKindOrder(right.entry.kind);
				return kindDiff !== 0 ? kindDiff : left.index - right.index;
			});
			return { ...item.group, entries: indexed.map(item => item.entry) };
		});

	return {
		groups,
		total,
		matched: filteredEntries.length,
		detectedEmpty: input.detected.length === 0 && input.hidden.length === 0,
		filtered: input.query.trim() !== '',
	};
}
