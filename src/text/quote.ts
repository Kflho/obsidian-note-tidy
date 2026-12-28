/**
 * 引用行排版：`某人 说: 内容` → `` `某人：内容` ``。
 *
 * 聊天记录排版（`chat-log.ts`）与 Bangumi 讨论排版（`bangumi.ts`）都调用这里。
 * 复制出来的引用行写成「名字、空格、说、冒号、内容」；手工整理的讨论笔记里还有
 * 没写 `说` 的写法（`名字：内容`、`名字 内容`），名字由调用方给出参加讨论的人。
 *
 * 输出用行内代码。`>` 引用块要求引用与上一行之间留空行，行内代码没有这个要求，
 * 引用下面的解释可以紧接着写；引用内容也不再受空格排版影响。
 */

/** 名字：首字符不是空白或冒号，整段不含冒号，最长 60 个字符 */
const NAME = String.raw`[^\s:：][^:：]{0,60}?`;

/** 旧格式：`> “**某人** 说：内容”`（本插件旧版本的输出，也兼容手工写的同形引用） */
const OLD_QUOTE = new RegExp(String.raw`^>+[ \t]*“\s*\*\*(${NAME})\*\*\s*说[:：]\s*([\s\S]*?)”$`);

/** 复制品的原样：`某人 说: 内容` / `某人 说：内容` */
const RAW_QUOTE = new RegExp(String.raw`^(${NAME})\s+说[:：]\s*([\s\S]*)$`);

/** 正则里要转义的字符（名字可能有 `.` `(` 之类） */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 用行内代码包住一段文字。
 *
 * 内容里本身有反引号时围栏要比最长的那串长；内容首尾是反引号或空格时两侧垫一个空格，
 * 否则反引号会被当成围栏的一部分（CommonMark 规定的写法）。
 */
function codeSpan(text: string): string {
	let longest = 0;
	for (const run of text.match(/`+/g) ?? []) {
		longest = Math.max(longest, run.length);
	}
	const fence = '`'.repeat(longest + 1);
	const pad = /^[` ]|[` ]$/.test(text) ? ' ' : '';
	return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * 没写 `说` 的引用：`名字：内容`、`名字 内容`、`名字内容`。
 *
 * 只匹配 `names` 里出现过的名字（同一份聊天记录或同一个讨论里的发言者）——
 * 正文里的 `词语：底本`、`注意：先备份` 这类小标题不是人名，不会被换成引用。
 * 名字后面不能紧跟英文字母或数字，`KflhoTAT` 不会被当成 `Kflho`。
 */
function formatNamedQuote(line: string, names: readonly string[]): string | null {
	const known = names.map(name => name.trim()).filter(name => name !== '');
	if (known.length === 0) return null;

	const pattern = [...known]
		.sort((a, b) => b.length - a.length)
		.map(escapeRegExp)
		.join('|');
	const matched = new RegExp(String.raw`^(${pattern})(?![A-Za-z0-9])[ \t]*[：:]?[ \t]*([\s\S]*)$`, 'i')
		.exec(line);
	if (!matched) return null;

	const text = (matched[2] ?? '').trim();
	const written = (matched[1] ?? '').trim();
	if (text === '' || written === '') return null;
	// 名字按参加讨论的写法输出：正文里写成小写的 `kflho` 也归到 `Kflho`
	const canonical = known.find(name => name.toLowerCase() === written.toLowerCase()) ?? written;
	return codeSpan(`${canonical}：${text}`);
}

/**
 * 把一行引用排成 `` `名字：内容` ``。
 *
 * 认这几种输入：旧格式 `> “**某人** 说：内容”`、复制品的原样 `某人 说: 内容`、
 * 已经排好的 `` `某人：内容` ``（原样返回，重复排版不再产生改动），
 * 以及给了发言者名单时没写 `说` 的 `名字：内容` / `名字 内容`。
 * 这几种以外的行原样返回，`>` 引用块与已经带行内代码的行都不动。
 *
 * @param line 一行原文（缩进由调用方处理）
 * @param names 同一份聊天记录或同一个讨论里的发言者，用来认没写 `说` 的引用
 * @returns 引用行的新写法；不是引用行时原样返回
 */
export function formatQuoteLine(line: string, names: readonly string[] = []): string {
	const trimmed = line.trim();
	if (trimmed === '' || trimmed.startsWith('`')) return line;

	const old = OLD_QUOTE.exec(trimmed);
	if (old) {
		const name = (old[1] ?? '').trim();
		const text = (old[2] ?? '').trim();
		return name ? codeSpan(`${name}：${text}`) : line;
	}

	const raw = RAW_QUOTE.exec(trimmed);
	if (raw) {
		const name = (raw[1] ?? '').trim();
		const text = (raw[2] ?? '').trim();
		return name ? codeSpan(`${name}：${text}`) : line;
	}

	return formatNamedQuote(trimmed, names) ?? line;
}
