import { Plugin } from 'obsidian';
import { BatchRunner } from './batch';
import { registerCommands } from './commands';
import { DEFAULT_SETTINGS, ImageTransferSettingTab, resolveConvertPlan } from './settings';
import type { ImageTransferSettings } from './settings';
import { LocalApiServer } from './api/local-api-server';
import { normalizeLocalApiInfo } from './api/local-api';
import type { LocalApiInfo } from './api/local-api';
import { configureDebugLog, debugLogPath } from './debug-log';
import { scheduleClipboardPrewarm } from './image/clipboard';
import { ImageTasks } from './tasks';
import { registerFileMenu } from './ui/menus';
import { registerImageMenu, TIDY_IMAGES_LABEL } from './ui/image-menu';
import { registerCopyShortcut } from './ui/copy-shortcut';
import { registerPasteAutoFix } from './ui/paste-watch';
import { NoticeSuppressor } from './ui/notice-suppressor';
import { StatusBarProgress } from './ui/progress';
import { SelectionImageCount } from './ui/selection-count';
import { selectionCountExtension } from './ui/selection-status';

/**
 * 插件入口：只管生命周期与装配。
 *
 * 排版流水线、图片功能的实现都在各自模块里（见 CLAUDE.md 的源码结构）；
 * 本段代码只做三件事：读设置、把各部件接起来、注册命令与右键菜单。
 */
export default class ImageTransferPlugin extends Plugin {
	/**
	 * 设置：磁盘读回来之前先用默认值。
	 *
	 * 各处都通过 `() => this.settings` 现取，所以装配阶段用默认值不影响功能，
	 * 读回来之后 `loadSettings` 会把真实值合并进来。
	 */
	settings: ImageTransferSettings = { ...DEFAULT_SETTINGS };
	/** 设置读取的进度：写盘前先等它，写入的是读回来的设置 */
	private settingsLoaded: Promise<void> = Promise.resolve();
	private tasks!: ImageTasks;
	private selectionCount!: SelectionImageCount;
	/** 左侧栏的「整理图片」图标（设置里关掉时只是隐藏，不重建） */
	private ribbonEl: HTMLElement | null = null;
	/** 本机导入接口服务（设置里开启时才启动） */
	private localApiServer: LocalApiServer | null = null;
	/** 写入 data.json 的 localApi 字段（端口 / token / 是否开启；不是设置面板上的设置项） */
	private localApiInfo: LocalApiInfo = { enabled: false, port: 0, token: '' };
	/** 本机导入接口的启动 / 停止按顺序执行（设置面板里快速开关不会叠出两个服务） */
	private localApiSync: Promise<void> = Promise.resolve();

	async onload() {
		// 加载阶段只做同步装配：Obsidian 按插件计加载时间，超过 3 秒就在启动画面
		// 提示「插件加载时间过长」并给出禁用按钮；磁盘读取受杀毒软件、同步盘、线程池排队影响，
		// 可能卡到秒级（2026-12 用户报告的就是这条提示）。设置在后台读回，读回后统一刷一次显示。
		this.settingsLoaded = this.loadSettings();

		// 调试日志（默认关闭）：按设置开关实时决定是否写入，路径按库名区分
		let vaultName = 'vault';
		try {
			vaultName = this.app.vault.getName();
		} catch {
			vaultName = 'vault';
		}
		configureDebugLog({
			enabled: () => this.settings.debugLogEnabled === true,
			logPath: debugLogPath(vaultName),
		});

		// 状态栏进度条目（初始为空，批量操作时才显示）
		const statusBarItemEl = this.addStatusBarItem();
		statusBarItemEl.setText('');
		const progress = new StatusBarProgress(statusBarItemEl);

		// 状态栏的「选中内容的图片张数」——另占一格：批量进度会反复改写自己那格、
		// 完成后还延时清空，两者共用一个元素会互相覆盖
		this.selectionCount = new SelectionImageCount(
			this.addStatusBarItem(),
			() => this.settings.showSelectionImageCount === true
		);
		// Obsidian 没有"选区变化"事件，只能挂一个 CodeMirror 扩展（见 ui/selection-status.ts）
		this.registerEditorExtension(selectionCountExtension(text => this.selectionCount.update(text)));

		// 批量任务外壳：互斥锁 + 通知屏蔽 + 状态栏进度
		const notices = new NoticeSuppressor();
		// 卸载时撤掉屏蔽与 MutationObserver，body 上的类一并清掉
		this.register(() => { notices.dispose(); });
		const runner = new BatchRunner(this.app, progress, notices);
		this.tasks = new ImageTasks(this.app, () => this.settings, runner, progress, () => this.saveSettings(), this.manifest.id);

		registerCommands(this, this.tasks);
		registerFileMenu(this, this.tasks, () => this.settings);
		// 「复制图片」放在编辑器 / 图片的右键菜单上（不是文件菜单）
		registerImageMenu(this, this.tasks, () => this.settings);
		// 可选的 Ctrl+C 接管（设置里开启后才生效）
		registerCopyShortcut(this, this.tasks, () => this.settings);
		// 粘贴聊天记录时自动执行「快速修复聊天记录」（设置里可关）
		registerPasteAutoFix(this, this.tasks, () => this.settings);
		// 左侧栏的「整理图片」图标：**一键整理**（转换格式 + 合并重复副本 + 清理没人引用的附件）。
		// 图标沿用 Clear Unused Images 那个 `image-file` —— 想用它替代对方的按钮时，
		// 位置与图标都不变，只是干的事变成了"转换 + 合并 + 清理"。
		this.ribbonEl = this.addRibbonIcon('image-file', TIDY_IMAGES_LABEL, () => {
			void this.tasks.tidyImages(false);
		});
		this.refreshRibbonIcon();

		this.addSettingTab(new ImageTransferSettingTab(this.app, this));
		// 剪贴板脚本的预热押到工作区就绪之后：它要拉起 powershell.exe，
		// 进程创建与脚本判定的耗时不受插件控制（见 image/clipboard.ts 的 scheduleClipboardPrewarm）
		this.register(scheduleClipboardPrewarm(this.app.workspace));
		// 卸载时停掉本机导入接口（同步摘掉引用，close 异步完成）
		this.register(() => {
			const server = this.localApiServer;
			this.localApiServer = null;
			if (server) void server.stop();
		});
	}

	/** 读回设置；读失败时保留默认值，加载照常结束 */
	async loadSettings(): Promise<void> {
		try {
			const data = (await this.loadData()) as (ImageTransferSettings & { localApi?: unknown }) | null;
			if (data) {
				const { localApi, ...settings } = data;
				this.localApiInfo = normalizeLocalApiInfo(localApi);
				Object.assign(this.settings, settings);
			}
		} catch (error) {
			console.error('[note-tidy] 读取设置失败，本次使用默认设置', error);
		}
		this.refreshSettingsDependents();
	}

	async saveSettings() {
		// 写盘前先等设置读回：写入的才是用户读进来的那一份
		await this.settingsLoaded;
		await this.saveData({ ...this.settings, localApi: this.localApiInfo });
		this.refreshSettingsDependents();
	}

	/** 设置到位或改完之后刷一次依赖设置的显示（左侧栏图标、状态栏选区计数、本机导入接口） */
	private refreshSettingsDependents(): void {
		this.refreshRibbonIcon();
		this.refreshSelectionCount();
		this.scheduleLocalApiSync();
	}

	/** 按设置开关启动 / 停止本机导入接口；多次调用按顺序执行 */
	private scheduleLocalApiSync(): void {
		this.localApiSync = this.localApiSync
			.then(() => this.applyLocalApiState())
			.catch((error) => {
				console.error('[note-tidy] 本机导入接口状态同步失败', error);
			});
	}

	private async applyLocalApiState(): Promise<void> {
		const shouldRun = this.settings.localApiEnabled === true;
		if (shouldRun && !this.localApiServer) {
			const server = new LocalApiServer({
				token: this.localApiInfo.token,
				handlers: {
					isReady: () => this.tasks !== undefined,
					targetFormat: () => this.localApiTargetFormat(),
					importImages: (request) => this.tasks.importLocalImages(request),
					tidyImages: () => this.tasks.localTidyImages(),
				},
			});
			this.localApiServer = server;
			try {
				const { port, token } = await server.start();
				this.localApiInfo = { enabled: true, port, token };
				await this.persistLocalApiInfo();
			} catch (error) {
				console.error('[note-tidy] 启动本机导入接口失败', error);
				if (this.localApiServer === server) this.localApiServer = null;
				this.localApiInfo = { ...this.localApiInfo, enabled: false, port: 0 };
				await this.persistLocalApiInfo();
			}
			return;
		}
		if (!shouldRun && this.localApiServer) {
			const server = this.localApiServer;
			this.localApiServer = null;
			await server.stop();
			this.localApiInfo = { ...this.localApiInfo, enabled: false };
			await this.persistLocalApiInfo();
			return;
		}
		if (shouldRun && this.localApiServer && !this.localApiInfo.enabled) {
			this.localApiInfo = {
				enabled: true,
				port: this.localApiServer.port,
				token: this.localApiServer.token,
			};
			await this.persistLocalApiInfo();
		}
	}

	/** 把端口 / token 写回 data.json（只写数据、不再触发状态同步） */
	private async persistLocalApiInfo(): Promise<void> {
		try {
			await this.saveData({ ...this.settings, localApi: this.localApiInfo });
		} catch (error) {
			console.error('[note-tidy] 写入本机导入接口信息失败', error);
		}
	}

	/** `/health` 里的目标格式：按当前转换设置规范化成小写，读不出来时用设置里的原值 */
	private localApiTargetFormat(): string {
		const plan = resolveConvertPlan(this.settings);
		return plan ? plan.format.toLowerCase() : (this.settings.vaultConvertFormat ?? '');
	}

	/** 按设置显示 / 隐藏左侧栏那个「整理图片」图标 */
	private refreshRibbonIcon(): void {
		if (!this.ribbonEl) return;
		this.ribbonEl.toggleClass('note-tidy-ribbon-hidden', this.settings.tidyImagesRibbonIcon === false);
	}

	/** 按编辑器里当前的选区刷新状态栏那一格（拿不到编辑器时当作"没有选中"） */
	private refreshSelectionCount(): void {
		if (!this.selectionCount) return;
		const editor = this.app.workspace.activeEditor?.editor;
		const selected = editor && editor.somethingSelected() ? editor.getSelection() : '';
		this.selectionCount.update(selected);
	}
}
