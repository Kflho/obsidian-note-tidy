import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * 调试日志：开启调试模式后，把粘贴与写回链路的关键步骤追加写到系统临时目录的日志文件。
 *
 * 默认关闭（设置「菜单与交互 → 调试」的 `debugLogEnabled`）；关闭时不产生任何磁盘写入。
 * 每次开启后的第一条日志会清空上次会话留下的旧内容，避免新旧记录混在一起。
 * 日志路径带库名（`note-tidy-debug-<库名>.log`），多个库同时开启也不会混写。
 */
export interface DebugLogConfig {
	/** 是否开启调试（实时读取设置） */
	enabled: () => boolean;
	/** 日志文件的绝对路径 */
	logPath: string;
}

let current: DebugLogConfig = { enabled: () => false, logPath: '' };
/** 本次开启后是否已经写过（用于第一条日志清空旧内容） */
let sessionActive = false;

/** 日志文件路径：系统临时目录下按库名区分的文件（库名里不能做文件名的字符换成下划线） */
export function debugLogPath(vaultName: string): string {
	const safe = (vaultName || 'vault').replace(/[\\/:*?"<>|\s]+/g, '_');
	return path.join(os.tmpdir(), `note-tidy-debug-${safe}.log`);
}

/** 配置调试日志（main.ts 在 onload 时调用；开关实时读取设置） */
export function configureDebugLog(config: DebugLogConfig): void {
	current = config;
	sessionActive = false;
}

/** 写一条调试日志：关闭调试时什么都不做；开启后每次会话的第一条会清空旧日志 */
export function debugTrace(step: string, payload: unknown): void {
	let enabled = false;
	try {
		enabled = current.enabled() === true;
	} catch {
		enabled = false;
	}
	if (!enabled) {
		sessionActive = false;
		return;
	}
	try {
		if (!sessionActive) {
			fs.writeFileSync(current.logPath, '');
			sessionActive = true;
		}
		fs.appendFileSync(current.logPath, `${new Date().toISOString()} ${step} ${JSON.stringify(payload)}\n`);
	} catch {
		// 调试日志写不进去不影响主流程
	}
}
