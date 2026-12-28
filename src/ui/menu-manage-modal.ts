import { Modal, Setting } from 'obsidian';
import type { App } from 'obsidian';
import { MENU_SCOPES, MENU_SCOPE_LABELS, emptyHiddenItems, withHiddenItem } from './menu-hidden';
import type { HiddenItems, MenuScope } from './menu-hidden';
import { OWN_ITEMS, OWN_ITEM_SCOPES } from './image-menu';
import type { OwnItemKey } from './image-menu';
import { withAddedCommand } from './menu-commands';
import type { AddedCommands, MenuCommandInfo } from './menu-commands';
import { buildMenuPanel } from './menu-panel';
import type { MenuPanelEntry } from './menu-panel';
import { MenuCommandPickerModal } from './menu-command-picker-modal';
import type { DetectedMenuItem } from './menu-source';

/**
 * 右键菜单管理面板：按图片 / 笔记 / 文件夹三个菜单分页，每页按来源分组列菜单项。
 *
 * 每条来源分组标题写明来自哪个插件或 Obsidian 原生：
 * - 本插件自带的菜单项：开关对应各自设置字段，不进入隐藏名单；
 * - 追加的命令：来自任意插件或 Obsidian 原生，可移除；
 * - 最近一次检测到的菜单项：开关控制显隐，已隐藏的项仍保留在清单中。
 *
 * 三条约束：
 * 1. 开关一律"开着 = 显示"；
 * 2. 本插件自己的项与追加的命令不进入隐藏名单；
 * 3. 检测项里的已隐藏项必须继续列出，否则用户关闭一项后无法重新打开。
 *
 * 面板只维护开关、追加命令与写回设置，菜单逻辑在 menu-injector.ts 与 image-menu.ts。
 */
export interface MenuManageModalOptions {
	/** 三个菜单各自最近一次检测到的项（含来源） */
	detected: Record<MenuScope, DetectedMenuItem[]>;
	/** 当前被隐藏的项（按作用域分） */
	hidden: HiddenItems;
	/** 本插件各项开关 */
	ownItems: Record<OwnItemKey, boolean>;
	/** 追加到菜单的命令（按作用域分） */
	addedCommands: AddedCommands;
	/** 当前可用命令（添加命令弹窗用） */
	commands: MenuCommandInfo[];
	/** 插件 ID → 显示名（来源分组标题用） */
	pluginNames: Record<string, string>;
	/** 本插件 ID */
	ownPluginId: string;
	/** 打开时选中的菜单（省略时取第一个检测到的菜单，否则图片菜单） */
	initialScope?: MenuScope;
	/** 写回设置并写入磁盘 */
	save: (next: {
		hidden: HiddenItems;
		ownItems: Record<OwnItemKey, boolean>;
		addedCommands: AddedCommands;
	}) => Promise<void>;
}

/** 三层各自"还没打开过"时的提示：告诉用户怎么让清单出现 */
const EMPTY_HINTS: Record<MenuScope, string> = {
	image: '还没有检测到图片菜单。请先在笔记中右键一次图片。',
	note: '还没有检测到笔记菜单。请先在笔记正文中右键一次。',
	folder: '还没有检测到文件夹菜单。请先在文件列表中右键一次。',
};

export class MenuManageModal extends Modal {
	private hidden: HiddenItems;
	private ownItems: Record<OwnItemKey, boolean>;
	private added: AddedCommands;
	private activeScope: MenuScope;
	private query = '';
	/** 首屏与重画期间忽略 setValue 的回调（有些控件版本会回调 onChange） */
	private rendering = true;

	private tabsEl: HTMLElement | null = null;
	private searchInput: HTMLInputElement | null = null;
	private statusEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;

	constructor(app: App, private readonly config: MenuManageModalOptions) {
		super(app);
		this.hidden = {
			image: [...config.hidden.image],
			note: [...config.hidden.note],
			folder: [...config.hidden.folder],
		};
		this.ownItems = { ...config.ownItems };
		this.added = {
			image: [...config.addedCommands.image],
			note: [...config.addedCommands.note],
			folder: [...config.addedCommands.folder],
		};
		this.activeScope = this.resolveInitialScope();
	}

	private resolveInitialScope(): MenuScope {
		if (this.config.initialScope) return this.config.initialScope;
		return MENU_SCOPES.find(scope => this.config.detected[scope].length > 0) ?? 'image';
	}

	onOpen(): void {
		this.modalEl.addClass('ait-image-menu-modal');
		this.contentEl.addClass('ait-image-menu-modal');
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
		this.tabsEl = null;
		this.searchInput = null;
		this.statusEl = null;
		this.listEl = null;
	}

	/** 建立面板骨架：标题、说明、菜单页签、搜索、列表与底部操作区 */
	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.rendering = true;

		const root = contentEl.createDiv({ cls: 'note-tidy-menu-manager' });
		const head = root.createDiv({ cls: 'note-tidy-menu-head' });
		head.createEl('h2', { text: '管理右键菜单' });
		head.createEl('p', { text: '按来源列出菜单项；开关控制显示，也可加入任意命令。' });

		this.tabsEl = root.createDiv({ cls: 'note-tidy-scope-tabs', attr: { role: 'tablist' } });

		const toolbar = root.createDiv({ cls: 'note-tidy-menu-toolbar' });
		this.searchInput = toolbar.createEl('input', {
			cls: 'note-tidy-menu-search',
			type: 'search',
			attr: { placeholder: '', 'aria-label': '' },
		});
		this.searchInput.addEventListener('input', () => {
			this.query = this.searchInput?.value ?? '';
			this.renderList();
		});
		const addButton = toolbar.createEl('button', {
			cls: 'note-tidy-add-command',
			text: '添加命令…',
			attr: { type: 'button' },
		});
		addButton.addEventListener('click', () => { this.openCommandPicker(); });

		this.statusEl = root.createDiv({ cls: 'note-tidy-menu-status' });
		this.listEl = root.createDiv({ cls: 'note-tidy-menu-list' });

		const footer = root.createDiv({ cls: 'note-tidy-menu-footer' });
		const restore = footer.createEl('button', {
			text: '全部恢复显示',
			attr: { type: 'button' },
		});
		restore.addEventListener('click', () => { void this.restoreAll(); });
		const done = footer.createEl('button', {
			cls: 'mod-cta',
			text: '完成',
			attr: { type: 'button' },
		});
		done.addEventListener('click', () => this.close());

		this.renderTabs();
		this.updateSearchLabels();
		this.renderList();
		this.rendering = false;
	}

	private renderTabs(): void {
		const tabsEl = this.tabsEl;
		if (!tabsEl) return;
		tabsEl.empty();
		for (const scope of MENU_SCOPES) {
			const selected = scope === this.activeScope;
			const tab = tabsEl.createEl('button', {
				cls: selected ? 'note-tidy-scope-tab is-active' : 'note-tidy-scope-tab',
				text: `${MENU_SCOPE_LABELS[scope]}菜单`,
				attr: {
					type: 'button',
					role: 'tab',
					'aria-selected': String(selected),
					'data-scope': scope,
				},
			});
			tab.addEventListener('click', () => {
				if (this.activeScope === scope) return;
				this.activeScope = scope;
				this.query = '';
				if (this.searchInput) this.searchInput.value = '';
				this.renderTabs();
				this.updateSearchLabels();
				this.renderList();
			});
		}
	}

	private updateSearchLabels(): void {
		if (!this.searchInput) return;
		const label = MENU_SCOPE_LABELS[this.activeScope];
		const placeholder = `搜索${label}菜单的选项`;
		this.searchInput.setAttribute('placeholder', placeholder);
		this.searchInput.setAttribute('aria-label', placeholder);
	}

	/** 画当前菜单页的列表（搜索与开关变化只重画列表，保留页签与搜索输入） */
	private renderList(): void {
		const listEl = this.listEl;
		if (!listEl) return;
		this.rendering = true;

		const scope = this.activeScope;
		const ownItems = (Object.keys(OWN_ITEM_SCOPES) as OwnItemKey[])
			.filter(key => OWN_ITEM_SCOPES[key].includes(scope))
			.map(key => ({
				key,
				title: OWN_ITEMS[key].title,
				desc: OWN_ITEMS[key].desc,
				enabled: this.ownItems[key],
			}));
		const model = buildMenuPanel({
			scope,
			ownItems,
			addedIds: this.added[scope],
			detected: this.config.detected[scope],
			hidden: this.hidden[scope],
			commands: this.config.commands,
			pluginNames: this.config.pluginNames,
			ownPluginId: this.config.ownPluginId,
			query: this.query,
		});

		listEl.empty();
		if (this.statusEl) {
			this.statusEl.setText(model.filtered
				? `匹配 ${model.matched} / ${model.total} 项。`
				: `共 ${model.total} 项。`);
		}

		if (model.matched === 0) {
			listEl.createDiv({
				cls: 'note-tidy-menu-empty',
				text: `没有匹配「${this.query.trim()}」的选项。`,
			});
			this.rendering = false;
			return;
		}

		for (const group of model.groups) {
			const section = listEl.createDiv({ cls: 'note-tidy-menu-source-group' });
			const heading = section.createDiv({ cls: 'note-tidy-menu-source-heading' });
			heading.createSpan({ cls: 'note-tidy-menu-source-name', text: group.sourceLabel });
			heading.createSpan({ cls: 'note-tidy-menu-source-count', text: `${group.entries.length} 项` });

			for (const entry of group.entries) this.renderEntry(section, entry);
		}

		if (!model.filtered && model.detectedEmpty) {
			listEl.createDiv({ cls: 'note-tidy-menu-hint', text: EMPTY_HINTS[scope] });
		}
		this.rendering = false;
	}

	private renderEntry(container: HTMLElement, entry: MenuPanelEntry): void {
		const scope = this.activeScope;

		if (entry.kind === 'own') {
			const key = entry.key as OwnItemKey;
			this.addToggle(container, entry.title, entry.enabled, entry.desc, (value) => {
				this.ownItems = { ...this.ownItems, [key]: value };
			});
			return;
		}

		if (entry.kind === 'detected') {
			this.addToggle(container, entry.title, entry.enabled, entry.desc, (value) => {
				this.hidden = withHiddenItem(this.hidden, scope, entry.title, !value);
			});
			return;
		}

		const setting = new Setting(container)
			.setName(entry.title)
			.setClass('note-tidy-menu-row-added');
		if (entry.desc) setting.setDesc(entry.desc);
		setting.nameEl.createSpan({ cls: 'note-tidy-added-badge', text: '已添加' });

		const commandId = entry.commandId ?? '';
		setting.addButton(button => button
			.setButtonText('移除')
			.setTooltip(`从${MENU_SCOPE_LABELS[scope]}菜单移除`)
			.onClick(async () => {
				this.added = withAddedCommand(this.added, scope, commandId, false);
				await this.persist();
			}));
	}

	/** 一行开关：`value` 是"开着 = 显示" */
	private addToggle(
		container: HTMLElement,
		name: string,
		value: boolean,
		desc: string,
		apply: (value: boolean) => void
	): void {
		const setting = new Setting(container).setName(name);
		if (desc) setting.setDesc(desc);
		setting.addToggle(toggle => toggle
			.setValue(value)
			.onChange(async (next: boolean) => {
				apply(next);
				if (this.rendering) return;
				await this.persist();
			}));
	}

	private openCommandPicker(): void {
		const picker = new MenuCommandPickerModal(this.app, {
			scope: this.activeScope,
			commands: this.config.commands,
			added: this.added,
			pluginNames: this.config.pluginNames,
			ownPluginId: this.config.ownPluginId,
			onPick: async (commandId) => {
				this.added = withAddedCommand(this.added, this.activeScope, commandId, true);
				this.query = '';
				if (this.searchInput) this.searchInput.value = '';
				await this.persist();
			},
		});
		picker.open();
	}

	private async restoreAll(): Promise<void> {
		this.hidden = emptyHiddenItems();
		await this.persist();
	}

	/** 存盘并重画列表：同一个开关可能出现在两个菜单页，切页时会按当前状态重画 */
	private async persist(): Promise<void> {
		await this.config.save({
			hidden: this.hidden,
			ownItems: this.ownItems,
			addedCommands: this.added,
		});
		this.renderList();
	}
}
