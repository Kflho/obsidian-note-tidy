/**
 * 把构建产物同步到 Obsidian 插件目录。
 *
 * 源码在仓库里，Obsidian 加载的是 vault 里的插件目录，那边只留运行用文件。
 * `npm run dev`（watch）与 `npm run build` 都在打包完成后自动调用本脚本；
 * 只改了 manifest 版本号、不想重新打包时直接 `npm run deploy`。
 *
 * 本脚本放在 `src/scripts/` 下，项目根取上两级：`manifest.json`、`outputs/`、
 * `deploy.local.json` 都相对项目根定位。
 *
 * 目标目录的取法：
 *   1. 环境变量 `OBSIDIAN_PLUGIN_DIR`（只同步这一个目录，覆盖本机配置）
 *   2. 仓库根的 `deploy.local.json`：
 *      `{ "pluginDirs": ["<vault>/.obsidian/plugins/<id>", "…"] }`
 *      也接受单个目录的旧写法 `{ "pluginDir": "<vault>/.obsidian/plugins/<id>" }`；
 *      两个字段同时存在时都同步。多个库各配一条，构建一次全部同步。
 *      （该文件在 `.gitignore` 里，模板见 `deploy.local.example.json`）
 * 没配、或目录不存在（例如在 CI 上构建）时跳过并打印一行提示，构建照常成功。
 *
 * 热重载：vault 里启用 hot-reload 插件时，插件目录里有空的 `.hotreload` 才会被自动重载。
 * 部署时在该目录补上 `.hotreload`（已存在则不改），并在复制后刷新目标文件的修改时间，
 * 让 hot-reload 发现这次部署。
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** 项目根（本脚本在 `src/scripts/` 下）。 */
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** 本机插件目录配置，不提交到版本库。 */
const LOCAL_CONFIG = path.join(projectRoot, "deploy.local.json");

/** 需要同步的运行用文件：main.js 来自交付包，manifest 在仓库根，styles 在 src。 */
const ARTIFACTS = [
	{ name: "main.js", from: "outputs/main.js" },
	{ name: "manifest.json", from: "manifest.json" },
	{ name: "styles.css", from: "src/styles.css" },
];

/** 从本机配置对象里收集插件目录：`pluginDirs` 数组与单个目录的旧写法 `pluginDir` 都接受，去空去重。 */
export function collectPluginDirs(config) {
	const dirs = [];
	if (!config || typeof config !== "object") return dirs;
	if (typeof config.pluginDir === "string") dirs.push(config.pluginDir.trim());
	if (Array.isArray(config.pluginDirs)) {
		for (const dir of config.pluginDirs) {
			if (typeof dir === "string") dirs.push(dir.trim());
		}
	}
	return [...new Set(dirs.filter(dir => dir !== ""))];
}

/** 读本机配置里的插件目录列表；没配或读不出来时返回空数组。 */
function readLocalPluginDirs() {
	try {
		return collectPluginDirs(JSON.parse(fs.readFileSync(LOCAL_CONFIG, "utf8")));
	} catch {
		return [];
	}
}

/** 目标插件目录列表：环境变量优先（只同步这一个目录），其次本机的 deploy.local.json（可多个）。 */
export function resolvePluginDirs() {
	const env = process.env.OBSIDIAN_PLUGIN_DIR;
	if (typeof env === "string" && env.trim() !== "") return [env.trim()];
	return readLocalPluginDirs();
}

/** 目标插件目录（单个，兼容旧调用方）：取第一个；没有时返回空串。 */
export function resolvePluginDir() {
	return resolvePluginDirs()[0] ?? "";
}

/** 在插件目录放空的 `.hotreload`（hot-reload 插件靠它识别可热重载的插件）；已有文件不改动。 */
function ensureHotReloadMarker(target) {
	const marker = path.join(target, ".hotreload");
	try {
		if (!fs.existsSync(marker)) fs.writeFileSync(marker, "");
	} catch (error) {
		console.warn(`[deploy] 创建 .hotreload 失败：${error.message}`);
	}
}

/**
 * 复制产物到各插件目录，返回复制过去的文件名。没配目录或目录不存在时返回空数组。
 * 单个文件缺失或复制失败只警告，不抛出：构建已经成功，同步失败不应让构建报错。
 */
export function deployArtifacts({ quiet = false, targets = resolvePluginDirs() } = {}) {
	if (targets.length === 0) {
		if (!quiet) {
			console.log(
				"[deploy] 跳过：没配插件目录。设环境变量 OBSIDIAN_PLUGIN_DIR，或在仓库根建 deploy.local.json（模板见 deploy.local.example.json）",
			);
		}
		return [];
	}

	const copied = [];
	for (const target of targets) {
		if (!fs.existsSync(target)) {
			if (!quiet) console.log(`[deploy] 跳过：插件目录不存在 ${target}`);
			continue;
		}
		ensureHotReloadMarker(target);
		const targetCopied = [];
		for (const artifact of ARTIFACTS) {
			const from = path.join(projectRoot, artifact.from);
			if (!fs.existsSync(from)) {
				console.warn(`[deploy] 缺少 ${artifact.name}，跳过`);
				continue;
			}
			try {
				const dest = path.join(target, artifact.name);
				fs.copyFileSync(from, dest);
				// 复制可能保留源文件的修改时间：刷新成现在，hot-reload 才能发现这次部署
				const now = new Date();
				fs.utimesSync(dest, now, now);
				targetCopied.push(artifact.name);
			} catch (error) {
				console.warn(`[deploy] 复制 ${artifact.name} 失败：${error.message}`);
			}
		}
		if (!quiet && targetCopied.length > 0) {
			console.log(`[deploy] 已同步到插件目录：${targetCopied.join(", ")} → ${target}`);
		}
		copied.push(...targetCopied);
	}
	return copied;
}

// 直接 `node src/scripts/deploy.mjs` 时执行一次；被 esbuild.config.mjs import 时不执行。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const copied = deployArtifacts();
	if (copied.length === 0) process.exitCode = 1;
}
