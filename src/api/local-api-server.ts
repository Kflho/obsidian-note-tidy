/**
 * 本机导入接口的 HTTP 服务：只监听 `127.0.0.1`，默认关闭（设置里开启，见 `localApiEnabled`）。
 *
 * 路由：
 * - `GET /health`：无需 token，返回插件是否就绪、当前目标格式与端口；
 * - `POST /import`：带 token，请求 `{ paths, note? }`，批量导入本机图片并可选回写笔记；
 * - `POST /tidy-images`：带 token，等价于「整理图片」命令。
 *
 * 请求按到达顺序串行执行（同一时刻只跑一个导入 / 整理任务），避免并发写盘时名字相撞。
 * 不返回 CORS 头：浏览器网页无法跨域调用本机接口，本机脚本直接请求不受影响。
 */
import * as http from 'http';
import { randomBytes } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { isAuthorized, parseLocalImportRequest } from './local-api';
import type {
	LocalHealthResponse,
	LocalImportRequest,
	LocalImportResponse,
	LocalTidyResponse,
} from './local-api';

/** 只监听本机回环地址 */
export const LOCAL_API_HOST = '127.0.0.1';

/** 优先监听的端口；被占用时改用系统分配的端口 */
export const DEFAULT_LOCAL_API_PORT = 17321;

/** 请求体上限（2 MB）：一次导入 2000 个路径的 JSON 远小于它 */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** 接口背后的插件处理函数（由 main.ts 装配，测试里换成替身） */
export interface LocalApiHandlers {
	/** 插件是否就绪（vault 与任务已装配） */
	isReady(): boolean;
	/** 当前导入的目标格式（小写，如 `webp`） */
	targetFormat(): string;
	importImages(request: LocalImportRequest): Promise<LocalImportResponse>;
	tidyImages(): Promise<LocalTidyResponse>;
}

export interface LocalApiServerOptions {
	handlers: LocalApiHandlers;
	/** 上次写入 data.json 的 token；为空或过短时启动时重新生成 */
	token?: string;
	/** 优先监听的端口（默认 `DEFAULT_LOCAL_API_PORT`） */
	port?: number;
}

/** 请求体超过上限时抛出，路由层映射到 413 */
class BodyTooLargeError extends Error {
	constructor() {
		super('请求体超过 2 MB 上限。');
	}
}

/** 在 127.0.0.1 上监听指定端口，返回实际端口（端口传 0 时由系统分配） */
function listenOn(server: http.Server, port: number): Promise<number> {
	return new Promise((resolve, reject) => {
		const onError = (err: Error): void => {
			server.off('listening', onListening);
			reject(err);
		};
		const onListening = (): void => {
			server.off('error', onError);
			const address = server.address();
			resolve(typeof address === 'object' && address !== null ? address.port : port);
		};
		server.once('error', onError);
		server.once('listening', onListening);
		server.listen(port, LOCAL_API_HOST);
	});
}

/** 端口被占用（换下一个可用端口重试） */
function isAddrInUse(err: unknown): boolean {
	return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'EADDRINUSE';
}

/** 读请求体；超过上限时拒绝 */
function readBody(req: IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let rejected = false;
		req.on('data', (chunk: Buffer) => {
			if (rejected) return;
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				rejected = true;
				reject(new BodyTooLargeError());
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (!rejected) resolve(Buffer.concat(chunks).toString('utf8'));
		});
		req.on('error', (err) => {
			if (!rejected) reject(err);
		});
	});
}

/** 写 JSON 响应 */
function sendJson(res: ServerResponse, status: number, body: unknown): void {
	if (res.headersSent) return;
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(payload),
		'Cache-Control': 'no-store',
	});
	res.end(payload);
}

export class LocalApiServer {
	private server: http.Server | null = null;
	private currentPort = 0;
	private currentToken = '';
	private queue: Promise<void> = Promise.resolve();

	constructor(private readonly options: LocalApiServerOptions) {}

	/** 是否正在监听 */
	get running(): boolean {
		return this.server !== null;
	}

	/** 实际监听的端口（未启动时为 0） */
	get port(): number {
		return this.currentPort;
	}

	/** 当前使用的 token（启动后才有值） */
	get token(): string {
		return this.currentToken;
	}

	/**
	 * 开始监听：优先用 `DEFAULT_LOCAL_API_PORT`（或 options.port），被占用时改用系统分配的端口。
	 * 同一个实例重复调用返回当前端口。
	 */
	async start(): Promise<{ port: number; token: string }> {
		if (this.server) return { port: this.currentPort, token: this.currentToken };

		const existing = this.options.token;
		this.currentToken = typeof existing === 'string' && existing.length >= 16
			? existing
			: randomBytes(24).toString('hex');

		const server = http.createServer((req, res) => {
			void this.handle(req, res);
		});
		this.server = server;
		const preferred = this.options.port ?? DEFAULT_LOCAL_API_PORT;
		try {
			this.currentPort = await listenOn(server, preferred);
		} catch (err) {
			if (isAddrInUse(err)) {
				this.currentPort = await listenOn(server, 0);
			} else {
				this.server = null;
				throw err;
			}
		}
		return { port: this.currentPort, token: this.currentToken };
	}

	/** 停止监听并断开现有连接 */
	async stop(): Promise<void> {
		const server = this.server;
		this.server = null;
		if (!server) return;
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			// Node 18.2+ 才有的方法（旧版 @types/node 没声明）；断开 keep-alive 连接，停止后端口立刻不可连
			const closable = server as unknown as { closeAllConnections?: () => void };
			closable.closeAllConnections?.();
		});
		this.currentPort = 0;
	}

	/** 排进串行队列：前一个任务完成（成功或失败）后再执行下一个 */
	private enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task, task);
		this.queue = run.then(() => undefined, () => undefined);
		return run;
	}

	/** 请求头里的 token 是否有效 */
	private authorized(req: IncomingMessage): boolean {
		const authorization = req.headers.authorization;
		const tokenHeader = req.headers['x-note-tidy-token'];
		const headerValue = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
		return isAuthorized(
			typeof authorization === 'string' ? authorization : undefined,
			typeof headerValue === 'string' ? headerValue : undefined,
			this.currentToken
		);
	}

	private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		try {
			const url = new URL(req.url ?? '/', `http://${LOCAL_API_HOST}`);
			const method = (req.method ?? 'GET').toUpperCase();

			if (url.pathname === '/health') {
				if (method !== 'GET') {
					sendJson(res, 405, { ok: false, error: 'method not allowed' });
					return;
				}
				const health: LocalHealthResponse = {
					ok: true,
					ready: this.options.handlers.isReady(),
					targetFormat: this.options.handlers.targetFormat(),
					port: this.currentPort,
				};
				sendJson(res, 200, health);
				return;
			}

			if (url.pathname === '/import' || url.pathname === '/tidy-images') {
				if (method !== 'POST') {
					sendJson(res, 405, { ok: false, error: 'method not allowed' });
					return;
				}
				if (!this.authorized(req)) {
					sendJson(res, 401, { ok: false, error: 'unauthorized' });
					return;
				}
				if (url.pathname === '/tidy-images') {
					const response = await this.enqueue(() => this.options.handlers.tidyImages());
					sendJson(res, response.ok ? 200 : 409, response);
					return;
				}

				let raw: unknown;
				try {
					const body = await readBody(req);
					raw = body.trim() === '' ? {} : JSON.parse(body);
				} catch (err) {
					const status = err instanceof BodyTooLargeError ? 413 : 400;
					sendJson(res, status, {
						ok: false,
						error: err instanceof Error ? err.message : '请求体不是合法 JSON。',
					});
					return;
				}
				const parsed = parseLocalImportRequest(raw);
				if (!parsed.ok) {
					sendJson(res, 400, { ok: false, error: parsed.error });
					return;
				}
				const response = await this.enqueue(() => this.options.handlers.importImages(parsed.request));
				sendJson(res, response.ok ? 200 : 400, response);
				return;
			}

			sendJson(res, 404, { ok: false, error: 'not found' });
		} catch (err) {
			sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'internal error' });
		}
	}
}
