import { Modal } from 'obsidian';
import type { App } from 'obsidian';
import { buildCommandPickerGroups } from './menu-commands';
import type { AddedCommands, MenuCommandInfo } from './menu-commands';
import { MENU_SCOPE_LABELS } from './menu-hidden';
import type { MenuScope } from './menu-hidden';

/**
 * 「添加命令到右键菜单」弹窗：按来源分组列出可用命令，支持搜索，点击一条即加入。
 *
 * 已加入当前菜单的命令不再列出；来源分组标题与主管理面板一致（本插件 / Obsidian 原生 /
 * 其他插件）。命令清单由调用方在打开时传入。
 */
export interface MenuCommandPickerModalOptions {
	scope: MenuScope;
	commands: MenuCommandInfo[];
	added: AddedCommands;
	pluginNames: Record<string, string>;
	ownPluginId: string;
	onPick: (commandId: string) => void | Promise<void>;
}

export class MenuCommandPickerModal extends Modal {
	private query = '';
	private listEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private busy = false;

	constructor(app: App, private readonly config: MenuCommandPickerModalOptions) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		const label = MENU_SCOPE_LABELS[this.config.scope];
		this.modalEl.addClass('ait-image-menu-modal');
		contentEl.empty();
		contentEl.addClass('ait-image-menu-modal');

		const root = contentEl.createDiv({ cls: 'note-tidy-menu-manager note-tidy-command-picker' });
		const head = root.createDiv({ cls: 'note-tidy-menu-head' });
		head.createEl('h2', { text: `添加命令到${label}菜单` });
		head.createEl('p', { text: `点击命令即可加入${label}菜单。` });

		const toolbar = root.createDiv({ cls: 'note-tidy-menu-toolbar' });
		const input = toolbar.createEl('input', {
			cls: 'note-tidy-menu-search',
			type: 'search',
			attr: {
				placeholder: '搜索命令名称或来源',
				'aria-label': '搜索命令名称或来源',
			},
		});
		input.addEventListener('input', () => {
			this.query = input.value;
			this.renderList();
		});

		this.statusEl = root.createDiv({ cls: 'note-tidy-menu-status' });
		this.listEl = root.createDiv({ cls: 'note-tidy-menu-list' });

		const footer = root.createDiv({ cls: 'note-tidy-menu-footer' });
		const cancel = footer.createEl('button', { text: '取消', attr: { type: 'button' } });
		cancel.addEventListener('click', () => this.close());

		this.renderList();
		window.setTimeout(() => { input.focus(); }, 0);
	}

	onClose(): void {
		this.contentEl.empty();
		this.listEl = null;
		this.statusEl = null;
	}

	private renderList(): void {
		const listEl = this.listEl;
		if (!listEl) return;
		const label = MENU_SCOPE_LABELS[this.config.scope];
		const model = buildCommandPickerGroups({
			commands: this.config.commands,
			added: this.config.added,
			scope: this.config.scope,
			pluginNames: this.config.pluginNames,
			ownPluginId: this.config.ownPluginId,
			query: this.query,
		});

		listEl.empty();
		if (this.statusEl) {
			this.statusEl.setText(model.filtered
				? `匹配 ${model.matched} / ${model.total} 条命令。`
				: `共 ${model.total} 条命令。`);
		}

		if (model.total === 0) {
			const text = this.config.commands.length === 0
				? '当前没有已注册的命令。'
				: `所有命令都已加入${label}菜单。`;
			listEl.createDiv({ cls: 'note-tidy-menu-empty', text });
			return;
		}
		if (model.matched === 0) {
			listEl.createDiv({
				cls: 'note-tidy-menu-empty',
				text: `没有匹配「${this.query.trim()}」的命令。`,
			});
			return;
		}

		for (const group of model.groups) {
			const section = listEl.createDiv({ cls: 'note-tidy-menu-source-group' });
			const heading = section.createDiv({ cls: 'note-tidy-menu-source-heading' });
			heading.createSpan({ cls: 'note-tidy-menu-source-name', text: group.sourceLabel });
			heading.createSpan({ cls: 'note-tidy-menu-source-count', text: `${group.commands.length} 条` });

			for (const choice of group.commands) {
				const row = section.createEl('button', {
					cls: 'note-tidy-command-choice',
					attr: { type: 'button' },
				});
				row.createSpan({ cls: 'note-tidy-command-choice-name', text: choice.name });
				row.addEventListener('click', () => { void this.choose(choice.id); });
			}
		}
	}

	private async choose(commandId: string): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			await this.config.onPick(commandId);
		} finally {
			this.busy = false;
			this.close();
		}
	}
}
