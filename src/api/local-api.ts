/**
 * 本机导入接口的类型与纯逻辑（不依赖 Obsidian 与 Node 模块）。
 *
 * 接口只监听 `127.0.0.1`，默认关闭；开启后端口与 token 写入 `data.json` 的 `localApi` 字段：
 * `{ "enabled": true, "port": 17321, "token": "…" }`。
 * HTTP 服务与路由在 `api/local-api-server.ts`，任务编排在 `tasks.ts` 的 `importLocalImages`。
 */

/** 一次 `/import` 请求最多导入的张数（防止误传超长列表） */
export const MAX_LOCAL_IMPORT_PATHS = 2000;

/** 写入 data.json 的运行时信息（不是设置面板上的设置项） */
export interface LocalApiInfo {
	/** 接口当前是否开启（关闭时保留上次的端口与 token） */
	enabled: boolean;
	/** 实际监听的端口；未启动时为 0 */
	port: number;
	/** 请求认证用的 token（开启时生成，关闭后保留） */
	token: string;
}

export interface LocalHealthResponse {
	ok: true;
	/** 插件是否就绪（vault 与任务已装配） */
	ready: boolean;
	/** 当前导入的目标格式（小写，如 `webp`） */
	targetFormat: string;
	/** 实际监听的端口 */
	port: number;
}

export interface LocalImportRequest {
	/** 本机图片文件的绝对路径 */
	paths: string[];
	/** 仓库内的笔记路径（定位附件夹，并把源路径 / 旧链接替换成最终双链）；省略时用当前打开的笔记 */
	note?: string;
}

export interface LocalImportItemResult {
	source: string;
	/** 写入仓库后的附件名（文件名；失败时为 null） */
	attachment: string | null;
	/** 最终写入笔记的双链（如 `![[xxx.webp|100]]`；失败时为 null） */
	link: string | null;
	action: 'imported' | 'failed';
	error?: string;
}

export interface LocalNoteRewriteResult {
	path: string;
	updated: boolean;
	replaced: number;
	error?: string;
}

export interface LocalImportResponse {
	/** 请求是否处理完成；单张失败看 results 里各项的 action */
	ok: boolean;
	results: LocalImportItemResult[];
	/** 请求带 note 时：笔记里替换的统计 */
	note?: LocalNoteRewriteResult;
	/** 请求整体失败时的原因（例如找不到 note） */
	error?: string;
}

export interface LocalTidyResponse {
	ok: boolean;
	error?: string;
}

/** 把 data.json 里的 localApi 收敛成合法形状（缺失或脏数据都按关闭、空 token 处理） */
export function normalizeLocalApiInfo(raw: unknown): LocalApiInfo {
	const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	const port = typeof obj.port === 'number' && Number.isInteger(obj.port) && obj.port >= 0 && obj.port <= 65535
		? obj.port
		: 0;
	const token = typeof obj.token === 'string' ? obj.token : '';
	return { enabled: obj.enabled === true, port, token };
}

/**
 * 校验请求头里的 token：`Authorization: Bearer <token>` 或 `X-Note-Tidy-Token: <token>`。
 *
 * 没配 token（接口未启动时应为空）时一律拒绝。
 */
export function isAuthorized(
	authorization: string | undefined,
	tokenHeader: string | undefined,
	token: string
): boolean {
	if (token === '') return false;
	if (typeof tokenHeader === 'string' && tokenHeader === token) return true;
	if (typeof authorization !== 'string') return false;
	const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
	return match !== null && (match[1] ?? '').trim() === token;
}

/** 校验 `/import` 请求体：`paths` 必须是非空字符串数组，`note` 可选 */
export function parseLocalImportRequest(
	raw: unknown
): { ok: true; request: LocalImportRequest } | { ok: false; error: string } {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return { ok: false, error: '请求体必须是 JSON 对象。' };
	}
	const obj = raw as Record<string, unknown>;
	if (!Array.isArray(obj.paths)) return { ok: false, error: 'paths 必须是字符串数组。' };
	if (obj.paths.length === 0) return { ok: false, error: 'paths 不能为空。' };
	if (obj.paths.length > MAX_LOCAL_IMPORT_PATHS) {
		return { ok: false, error: `一次最多导入 ${MAX_LOCAL_IMPORT_PATHS} 张图片。` };
	}
	const paths: string[] = [];
	for (const item of obj.paths) {
		if (typeof item !== 'string' || item.trim() === '') {
			return { ok: false, error: 'paths 里必须都是非空字符串。' };
		}
		paths.push(item.trim());
	}
	if (obj.note !== undefined && typeof obj.note !== 'string') {
		return { ok: false, error: 'note 必须是字符串。' };
	}
	const note = typeof obj.note === 'string' && obj.note.trim() !== '' ? obj.note.trim() : undefined;
	return { ok: true, request: note === undefined ? { paths } : { paths, note } };
}
