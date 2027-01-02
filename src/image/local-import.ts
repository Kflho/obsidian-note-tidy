/**
 * 本机导入接口的纯逻辑：笔记里的源路径 / 旧附件链接替换成导入后的双链。
 *
 * 请求解析与 token 校验在 `api/local-api.ts`；文件读取、命名、转码、写盘在
 * `image/transfer.ts` 的 `importLocalPaths` 与 `importImageBytes` 里。
 */

/** 一次成功导入对应的替换关系 */
export interface LocalImportMapping {
	/** 请求里的源文件绝对路径 */
	source: string;
	/** 源文件名（笔记里旧附件链接用的名字） */
	oldName: string;
	/** 仓库里的新附件名 */
	attachment: string;
	/** 写入笔记的最终双链（带默认尺寸，见 `defaultImageLink`） */
	link: string;
}

/** 源文件绝对路径的 basename（正斜杠与反斜杠都认） */
export function sourceBaseName(source: string): string {
	const parts = source.split(/[\\/]/);
	return parts[parts.length - 1] ?? source;
}

/** 正则里要转义的字符 */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 源绝对路径在笔记里可能出现的写法：原样、正斜杠、`file://` 两种前缀；长的排前面先替换。 */
function sourcePathVariants(source: string): string[] {
	const forward = source.replace(/\\/g, '/');
	const variants = new Set<string>([
		source,
		forward,
		`file:///${forward}`,
		`file://${source}`,
		`file://${forward}`,
	]);
	variants.delete('');
	return [...variants].sort((a, b) => b.length - a.length);
}

/**
 * 把笔记里的源绝对路径与旧附件链接替换成导入后的双链。
 *
 * 替换两类内容：
 * 1. 源绝对路径的几种写法（原样、正斜杠、`file:///…`、`file://…`），长的先替换；
 * 2. 旧附件链接 `![[旧名]]` / `![[旧名|…]]` / `![[路径/旧名]]` 与 Markdown 图片 `![…](…/旧名)`。
 *    旧名在这一批里出现不止一次时不替换旧的嵌入链接，避免把同名的另一张图也换掉。
 */
export function rewriteNoteImageLinks(
	content: string,
	mappings: LocalImportMapping[]
): { content: string; replaced: number } {
	let result = content;
	let replaced = 0;

	const nameCounts = new Map<string, number>();
	for (const mapping of mappings) {
		const key = mapping.oldName.toLowerCase();
		nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
	}

	for (const mapping of mappings) {
		for (const variant of sourcePathVariants(mapping.source)) {
			const parts = result.split(variant);
			if (parts.length > 1) {
				replaced += parts.length - 1;
				result = parts.join(mapping.link);
			}
		}
		if (mapping.oldName === '') continue;
		if ((nameCounts.get(mapping.oldName.toLowerCase()) ?? 0) !== 1) continue;
		const escaped = escapeRegExp(mapping.oldName);
		const wikilink = new RegExp(String.raw`!\[\[(?:[^\]\n|]*/)?${escaped}(?:\|[^\]\n]*)?\]\]`, 'gi');
		const markdown = new RegExp(String.raw`!\[[^\]\n]*\]\((?:[^)\n]*/)?${escaped}\)`, 'gi');
		for (const pattern of [wikilink, markdown]) {
			result = result.replace(pattern, () => {
				replaced++;
				return mapping.link;
			});
		}
	}

	return { content: result, replaced };
}
