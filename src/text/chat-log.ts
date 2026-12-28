/**
 * QQ/微信聊天记录排版引擎。
 *
 * 从 main.ts 中抽出为纯函数：输入原始文本，输出排版后的文本，除参数外不依赖任何
 * Obsidian API。这样既能保持 main.ts 精简，也便于脱离 Obsidian 单独验证幂等性。
 *
 * 严格幂等：重复执行不会产生多余空行、不会破坏已有排版。
 */

import { formatQuoteLine } from './quote';

/** 一条消息内同时含图片与文字时，图片的位置 */
export type ChatImageOrder = 'keep' | 'above' | 'below';

/** 正文缩进方式 */
export type ChatIndent = 'tab' | '2' | '4' | 'none';

export interface ChatLogOptions {
	/** 是否输出用户名 */
	showUsername: boolean;
	/** 是否输出日期 */
	showDate: boolean;
	/** 是否输出时间 */
	showTime: boolean;
	/** 实际缩进字符串，空字符串表示不缩进 */
	indent: string;
	/**
	 * 图片与文字的相对位置：`keep` 保持原顺序，`above` 把图片排到正文之前，`below` 排到之后。
	 * 图片与文字在同一行时一律分成两行（见 `splitImageLines`），与本项取值无关。
	 */
	imageOrder: ChatImageOrder;
	/**
	 * 相邻消息之间是否留空行（**总开关**，与头部信息开不开无关）：
	 * - 关（默认）：消息紧挨着，**源文里带的空行也去掉**（QQ / 微信 复制出来的记录常在消息之间带空行，
	 *   而这些对象本来就由头部或缩进分开）；
	 * - 开：相邻消息之间恰好留一行（源文里空了几行也只留一行）。
	 *
	 * 中间夹着作者自己的正文时不算"相邻消息"，该处空白原样保留。
	 */
	blankLineBetweenMessages: boolean;
	/** 相邻消息的时间戳与粘贴顺序不一致时，是否按时间先后输出（见 sortAdjacentMessages） */
	sortByTime: boolean;
	/** 是否去掉正文里的 `@昵称` 提及（见 stripMentions） */
	stripMentions: boolean;
	/**
	 * 用户名列表（一行一个，见 `parseMentionNames`）：补上通用取法识别不全的昵称，
	 * 名字中间带空格时靠它整段删掉。列表只是补充，没填的名字照样按空白与标点删。
	 */
	mentionNames: string[];
	/**
	 * 同一个人连发多条时合并成一条：只留第一条的头部，后面的正文接在它下面
	 * （见 `mergeSameUserMessages`）。中间夹着作者正文时不合并。
	 */
	mergeSameUser: boolean;
}

/**
 * 默认：用户名/日期/时间全显示、Tab 缩进、不调整图片顺序、相邻消息之间不留空行。
 *
 * ⚠️ 「不留空行」现在连**源文里消息之间的空行**一起去掉（见 `blankLineBetweenMessages`），
 * 所以默认值不再等于"旧版本原样"：已经排好版的聊天记录不含时间戳，不会被重新排版，
 * 只有**新粘进来的**记录才会看出差别。
 */
export const DEFAULT_CHAT_LOG_OPTIONS: ChatLogOptions = {
	showUsername: true,
	showDate: true,
	showTime: true,
	indent: '\t',
	imageOrder: 'keep',
	blankLineBetweenMessages: false,
	sortByTime: true,
	// 删正文是不可逆的改动，默认不开；要用的在设置里打开
	stripMentions: false,
	mentionNames: [],
	// 「同一个人多句话合并」是聊天记录的常见排版：连发多条时只留一个头部
	mergeSameUser: true,
};

/**
 * 「提取为纯内容」用的选项：不显示用户名 / 日期 / 时间，消息之间不留空行，
 * 图文消息保持原文顺序（图片上移 / 下移只用于完整格式）。
 *
 * 其余（正文缩进、按时间排序、去掉 @）沿用传入的选项 —— 两种粘贴共用同一批设置，
 * 不另开一套，免得两处各改一遍（设置面板「文本排版」页的「提取为纯内容的格式」那一组）。
 *
 * 保持原文顺序指不调整图片与文字块的先后；图片与文字在同一行时仍旧分成两行
 * （见 `splitImageLines`）。
 */
export function plainContentOptions(base: ChatLogOptions): ChatLogOptions {
	return {
		...base,
		showUsername: false,
		showDate: false,
		showTime: false,
		blankLineBetweenMessages: false,
		imageOrder: 'keep',
	};
}

/**
 * 正文里的 @ 提及：`@昵称`（QQ / 微信 复制出来的回复标记）。
 *
 * 昵称的取法分两层，两层都会执行：
 *
 * - **用户名列表**（设置面板「用户名列表」，`chatMentionNames`）里的名字先匹配，长的在前，
 *   名字后面接空白、标点或行尾。名字中间带空格（`@徐晃 何许人也`）时只有这一层能整个删掉；
 * - **通用取法**：昵称取"连续的非空白字符"，遇到空白、标点、引号、括号就停。
 *   没进列表的提及按这一层删。这样 `「@张三」你好` 只删提及，后面的正文不会被算作昵称的一部分。
 *
 * 因此用户名列表只补自动判断不了的昵称，列表外的提及同样会删掉。
 *
 * 两层共同的规则：
 *
 * - 半角 `@` 与全角 `＠` 都支持；前面不能是词字符（`foo@bar.com` 里的 `@bar.com` 不算）；
 * - 提及外面套着 `「」` `『』` `"` 的，连外壳一起删；
 * - 提及后面的空白一并覆盖，前面那格留着当分隔（`你好 @张三 再见` → `你好 再见`）。
 */

/** 通用取法的昵称：连续的、不是空白与标点引号的字符 */
const MENTION_NAME_TEXT = String.raw`[^\s@＠「」『』，。！？；：、,.!?;:"'（）()]+`;

/** 列表里的名字后面必须出现的边界：空白、标点、引号、括号或行尾 */
const MENTION_NAME_END = String.raw`[\s「」『』，。！？；：、,.!?;:"'（）()]`;

/** 正则里要转义的字符（列表里的名字可能有 `.` `(` 之类） */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 解析「用户名列表」：一行一个，也支持逗号、顿号分隔；开头的 `@` 去掉，重复的名字合并。
 *
 * 长的名字排前面，避免短名把长名截胡（列表里有"张三"和"张三丰"时，`@张三丰` 按后者删）。
 */
export function parseMentionNames(raw: string | undefined | null): string[] {
	if (!raw) return [];
	const names = raw
		.split(/[\n,，、]/)
		.map(name => name.trim().replace(/^[@＠]/, '').trim())
		.filter(name => name !== '');
	return [...new Set(names)].sort((a, b) => b.length - a.length);
}

/**
 * 一枚提及的写法：用户名列表里的名字先匹配，其余名字按通用取法匹配。
 *
 * 名字后面要跟边界，是为了不让列表里的短名截断更长的昵称：列表里只有"张三"时，
 * `@张三丰` 不按列表匹配，交给通用取法整段删掉，不会留下"丰"。
 */
function mentionBody(names: string[]): string {
	const named = names.map(name => `${escapeRegExp(name)}(?=${MENTION_NAME_END}|$)`);
	const alternatives = [...named, MENTION_NAME_TEXT].join('|');
	return String.raw`(?:「|『|")?[@＠](?:${alternatives})(?:」|』|")?[ \t\u00A0\u2005\u3000\u200B]*`;
}

/**
 * 去掉正文里的 `@昵称` 提及（聊天记录排版的可选步骤，默认关）。
 *
 * 逐行处理：提及被删掉后整行变空的（例如一条消息的正文就是 `@张三`），整行也一并去掉 ——
 * 否则会留下只剩缩进的空行。原本就是空行的行保持原样（那是作者写的段落间隔）。
 *
 * @param text 消息正文（可多行）
 * @param names 用户名列表；列表外的提及按空白与标点判断昵称边界
 * @returns 去过提及的正文；没有提及或不需要改动时原样返回
 */
export function stripMentions(text: string, names: string[] = []): string {
	if (!text || !/[@＠]/.test(text)) return text;

	const re = new RegExp(String.raw`(?<![\w@＠])${mentionBody(names)}`, 'g');
	const lines = text.split('\n').map(line => {
		const before = line;
		const after = line.replace(re, '').trim();
		return { before, after };
	});

	// 原本就空的行留着，被提及"清空"的行丢掉
	const kept = lines.filter(item => item.after !== '' || item.before === '');
	const result = kept.map(item => item.after).join('\n');
	return result === text ? text : result;
}

/**
 * 去掉**行首**的 `@昵称`（粘贴单条消息时没有头部行，排版流水线识别不出聊天记录）。
 *
 * QQ 只复制一条消息时没有「昵称 + 时间」那一行，`looksLikeChatLog` 判不出来，整段按普通文字处理。
 * 开着「去掉 @ 提及」时，行首那枚回复标记仍然要去掉；行中、行尾的 `@` 不动，那是正文里的用法。
 *
 * 整行只有提及的（`@张三` 单独一行）整行去掉；原本的空行原样保留。
 *
 * @param names 用户名列表；列表外的提及按空白与标点判断昵称边界
 * @returns 去过行首提及的文字；没有改动时原样返回
 */
export function stripLeadingMentions(text: string, names: string[] = []): string {
	if (!text || !/^[ \t]*(?:「|『|")?[@＠]/m.test(text)) return text;

	const re = new RegExp(String.raw`^[ \t]*${mentionBody(names)}`);
	const lines = text.split('\n').map(line => {
		const before = line;
		const match = re.exec(line);
		return { before, after: match ? line.slice(match[0].length) : line };
	});

	const kept = lines.filter(item => item.after !== '' || item.before.trim() === '');
	const result = kept.map(item => item.after).join('\n');
	return result === text ? text : result;
}

/** 时间戳锚点（与旧实现一致） */
const TIME_ANCHOR_RE =
	/(?:\d{1,4}[-/]\d{1,2}[-/]\d{1,2}(?::?\s+)?\d{1,2}:\d{2}:\d{2})|(?:\d{1,2}[-/]\d{1,2}(?::?\s+)?\d{1,2}:\d{2}:\d{2})|(?:\d{1,2}:\d{2}:\d{2})/g;

/** 一个时间戳锚点在原文中的位置与原文 */
interface TimeAnchor {
	start: number;
	end: number;
	text: string;
}

/** 扫出文本里所有时间戳锚点（排版与"这像不像聊天记录"共用同一把尺子） */
function findTimeAnchors(text: string): TimeAnchor[] {
	const anchors: TimeAnchor[] = [];
	const regex = new RegExp(TIME_ANCHOR_RE.source, 'g');
	let m: RegExpExecArray | null;
	while ((m = regex.exec(text)) !== null) {
		anchors.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
	}
	return anchors;
}

/** 时间戳之前最后一个非空白 token —— 旧实现用来识别用户名 */
const USER_BEFORE_ANCHOR_RE = /([^\n[\]\s:|：]+)\s*[:：]?\s*$/;

/**
 * 这份聊天记录里出现过的发言者。
 *
 * 引用行只在这些人里匹配没写 `说` 的 `名字：内容` 写法（见 `formatQuoteLine`）。
 * 正文里的 `注意：先备份` 这类小标题不是人名。头部信息全关时取不到名字，返回空名单，
 * 那时只识别带 `说` 的引用。
 */
function collectSpeakerNames(rawContent: string, anchors: TimeAnchor[]): string[] {
	const names = new Set<string>();
	for (const anchor of anchors) {
		const lineStart = rawContent.lastIndexOf('\n', anchor.start - 1) + 1;
		const matched = rawContent.substring(lineStart, anchor.start).match(USER_BEFORE_ANCHOR_RE);
		const name = (matched?.[1] ?? '').trim();
		if (name !== '') names.add(name);
	}
	return [...names];
}

/**
 * 本插件排版结果的"无用户名头部"：整行只有归一化后的时间戳。
 * 归一化 = 用 `/` 分隔且补零，与旧实现写出的头部格式一致。
 * 原始聊天文本常用 `-` 分隔或未补零（2024/1/5 14:30:25），不会命中。
 */
const NORMALIZED_HEADER_RE = /^(?:\d{4}\/\d{2}\/\d{2} )?\d{2}:\d{2}:\d{2}$/;

/**
 * 图片链接识别：Obsidian 双链嵌入（限定图片扩展名，避免误伤笔记嵌入）
 * 或 Markdown 图片语法。每次调用返回新的正则对象，避免 /g 状态残留。
 */
function imageTokenRegex(): RegExp {
	return /!\[\[[^\]\n]*?\.(?:png|jpg|jpeg|gif|bmp|webp|heic)(?:\|[^\]\n]*)?\]\]|!\[[^\]\n]*\]\([^)\n]*\)/gi;
}

/** 缩进选项 → 实际缩进字符串（未知取值回退为 Tab，兼容手改 data.json） */
export function resolveIndent(indent: string): string {
	switch (indent) {
		case 'tab':
			return '\t';
		case '2':
			return '  ';
		case '4':
			return '    ';
		case 'none':
			return '';
		default:
			return '\t';
	}
}

/**
 * 按设置拼装头部行。用户名/日期/时间可分别开关：
 * - 全部开启 → `用户名: 2024/01/05 14:30:25`（与旧版本一致）
 * - 仅用户名 → `用户名:`
 * - 隐藏用户名 → `2024/01/05 14:30:25`
 * - 全部关闭 → 空字符串，调用方不输出头部行
 */
function buildHeaderLine(
	userName: string,
	dateVal: string,
	timeVal: string,
	options: ChatLogOptions
): string {
	const timePart = [
		options.showDate ? dateVal : '',
		options.showTime ? timeVal : '',
	].filter(Boolean).join(' ');

	if (options.showUsername) {
		return timePart ? `${userName}: ${timePart}` : `${userName}:`;
	}
	return timePart;
}

/**
 * 收集所有图片链接在原文中的区间。
 *
 * 用途：用户名正则是"时间戳前最后一个非空白 token"，当正文以 Markdown 图片
 * `![说明](D:\pic\a.png)` 结尾时，它会抓取 `a.png)` 这种图片路径片段当成用户名，
 * 导致图片链接被切断。位于图片区间内的候选一律不算用户名。
 */
function collectImageRanges(rawContent: string): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	const re = imageTokenRegex();
	let m: RegExpExecArray | null;
	while ((m = re.exec(rawContent)) !== null) {
		ranges.push([m.index, m.index + m[0].length]);
		if (m.index === re.lastIndex) re.lastIndex++;
	}
	return ranges;
}

/** 候选区间是否与任一图片链接区间重叠 */
function overlapsImageToken(ranges: Array<[number, number]>, start: number, end: number): boolean {
	for (const [rangeStart, rangeEnd] of ranges) {
		if (start < rangeEnd && end > rangeStart) return true;
	}
	return false;
}

/**
 * 返回"用户名之前的行首缩进"的起点。
 *
 * 头部行自身带的缩进（`" \t李四 2024/1/5 14:31:02"` 里 `"李四"` 前面那截）不属于
 * 上一条消息的正文：用户名被抽出来重新拼头部后，这截空白如果不丢掉，就会以
 * "只剩空格与 Tab 的一行"留在两条消息之间 —— 也就是 `" \t"` 这类脏缩进的来源之一，
 * 每排一次版就多留一行。
 */
function skipIndentBefore(content: string, index: number): number {
	let start = index;
	while (start > 0) {
		const previous = content.charAt(start - 1);
		if (previous !== ' ' && previous !== '\t') break;
		start--;
	}
	return start;
}

/**
 * 判断某个时间戳是否为本插件排版结果的"无用户名头部"，是则返回该行起始位置，否则返回 -1。
 *
 * 隐藏用户名时，头部是独占一行的归一化时间戳。重新解析这类内容必须直接按
 * "无用户名消息"处理 —— 否则上一条正文的末行（或聊天记录上方笔记的最后一个词）
 * 会被用户名正则误判成用户名并丢弃，造成内容丢失。
 *
 * 返回行首位置，供调用方把该行之前的文本原样保留。
 */
function findUsernameLessHeaderLine(rawContent: string, anchorStart: number, anchorEnd: number): number {
	const lineStart = rawContent.lastIndexOf('\n', anchorStart - 1) + 1;
	// 时间戳必须独占一行：前面不能有用户名，后面不能有正文
	if (rawContent.substring(lineStart, anchorStart).trim() !== '') return -1;

	let lineEnd = rawContent.indexOf('\n', anchorEnd);
	if (lineEnd === -1) lineEnd = rawContent.length;
	if (rawContent.substring(anchorEnd, lineEnd).trim() !== '') return -1;

	return NORMALIZED_HEADER_RE.test(rawContent.substring(anchorStart, anchorEnd)) ? lineStart : -1;
}

/** 这个时间戳是不是"一条消息的头部" */
function isMessageHeader(text: string, anchor: TimeAnchor): boolean {
	// ① 本插件写出的无用户名头部：整行只有归一化时间戳
	if (findUsernameLessHeaderLine(text, anchor.start, anchor.end) >= 0) return true;
	// ② QQ / 微信 的头部：时间戳在同一行，前面是用户名
	const lineStart = text.lastIndexOf('\n', anchor.start - 1) + 1;
	return USER_BEFORE_ANCHOR_RE.test(text.substring(lineStart, anchor.start));
}

/**
 * 这一条头部**单独就够确定**是聊天记录吗（见 `looksLikeChatLog` 的两条判据）。
 *
 * 两条都要求**头部后面确实还有正文**（这一行剩下的、或下面还有行）：孤零零一行
 * `会议 14:30:25` 不算 —— 那更像作者自己写的一行记录，被当成消息排掉就是丢字
 * （头部信息全关时那行会整个消失）。
 */
function isDecisiveHeader(text: string, anchor: TimeAnchor): boolean {
	const after = text.substring(anchor.end);
	if (after.trim() === '') return false;

	// ① 带日期的头部：`2024/1/5 14:30:25`、`09-27 19:41:38`（日期分隔符必是 `/` 或 `-`），
	//    以及本插件写出的 `2024/01/05 14:30:25`。这种形状在正文里几乎不会出现，
	//    而 QQ / 微信 复制单条消息给出的正是它。
	if (/[-/]/.test(anchor.text)) return true;

	// ② 只有时分秒的头部：时间戳必须**独占行尾**（正文在下一行）。
	//    `会议 14:30:25 开始` 这种后面还跟着字的就不算 —— 那是正文里提了一句时间。
	const lineEnd = text.indexOf('\n', anchor.end);
	const restOfLine = lineEnd === -1 ? after : text.substring(anchor.end, lineEnd);
	return restOfLine.trim() === '';
}

/**
 * 这段文本像不像"粘贴进来的聊天记录"（决定要不要自动执行「快速修复聊天记录」）。
 *
 * 判据用的是排版引擎自己的那把尺子，**分两档**：
 *
 * - **一条就够**（`isDecisiveHeader`）：带日期的头部（`张三 2024/1/5 14:30:25`、
 *   本插件写出的 `2024/01/05 14:30:25`），或者时间戳独占行尾、下面还有正文的时分秒头部。
 *   2026-09 用户要的"单条消息也算聊天记录"—— 复制一条 QQ 消息（"两张图 + 一段话"）
 *   就只有一条头部，只处理两条等于永远不支持；
 * - **两条才算**（其余形状）：`张三: 14:30:25 你好 李四: 14:30:30 在的` 这种同一行的
 *   多条消息，头部后面紧跟着正文，单独一条与正文里提一句时间（`会议 14:30:25 开始`）
 *   分不开 —— 那就还是老规矩，两条才动手。
 */
export function looksLikeChatLog(text: string): boolean {
	let headers = 0;
	for (const anchor of findTimeAnchors(text)) {
		if (!isMessageHeader(text, anchor)) continue;
		if (isDecisiveHeader(text, anchor)) return true;
		headers++;
		if (headers >= 2) return true;
	}
	return false;
}

/**
 * 图片与文字处在同一行时，把图片单独放到一行。
 *
 * QQ / 微信 的图文消息在剪贴板 HTML 里把 `<img>` 写在文字中间，粘进 Obsidian 之后
 * 这一部分是 `![[图.png]]正文` 或 `文字![[图.png]]`，渲染出来图片与文字连在一起。
 * 排版后图片单独占一行：图片前面的文字留在原行，图片后面的文字移到下一行。
 *
 * 「图文消息中图片的位置」只决定图片排在文字上方还是下方，图片单独占一行不受这个设置控制：
 * 该设置取值为"保持原顺序"时，图片同样单独占一行。
 *
 * 整行只有图片链接时原样返回：同一行连写两张图片时不增加换行。
 */
function splitImageLines(lines: string[]): string[] {
	let changed = false;
	const result: string[] = [];

	for (const line of lines) {
		const pieces = splitLineAtImages(line);
		if (pieces.length <= 1) {
			result.push(line);
			continue;
		}
		changed = true;
		result.push(...pieces);
	}

	return changed ? result : lines;
}

/**
 * 按图片链接把一行分成若干段：相邻的图片链接合成一段，文字各成一段。
 *
 * 整行只有图片、只有文字或为空时返回一段，调用方据此判断这一行不需要分行。
 */
function splitLineAtImages(line: string): string[] {
	const matches = Array.from(line.matchAll(imageTokenRegex()));
	if (matches.length === 0) return [line];

	const pieces: string[] = [];
	/** 已经读过、尚未写入结果的相邻图片链接 */
	let images = '';
	let cursor = 0;

	for (const match of matches) {
		const before = line.substring(cursor, match.index).trim();
		if (before) {
			if (images) {
				pieces.push(images);
				images = '';
			}
			pieces.push(before);
		}
		images += match[0];
		cursor = match.index + match[0].length;
	}
	if (images) pieces.push(images);

	const after = line.substring(cursor).trim();
	if (after) pieces.push(after);

	return pieces.length > 0 ? pieces : [line];
}

/**
 * 调整一条消息内的图文顺序。
 * 仅当图片与文字同时存在时才重排；纯图片或纯文字保持原样，避免无谓改动。
 */
function reorderImages(lines: string[], order: 'above' | 'below'): string[] {
	const images: string[] = [];
	const texts: string[] = [];

	for (const line of lines) {
		const tokens = line.match(imageTokenRegex());
		if (!tokens || tokens.length === 0) {
			texts.push(line);
			continue;
		}

		const rest = line.replace(imageTokenRegex(), ' ').replace(/[ \t]+/g, ' ').trim();
		if (rest) texts.push(rest);
		for (const token of tokens) images.push(token);
	}

	// 纯图片 / 纯文字：没有可调整的相对位置
	if (images.length === 0 || texts.length === 0) return lines;

	return order === 'above' ? [...images, ...texts] : [...texts, ...images];
}

/**
 * 输出块：一条消息算一块（可以按时间排序），消息之间的零散文本各算一块。
 * 排序只发生在"相邻消息"之间，见 sortAdjacentMessages。
 */
interface OutputBlock {
	kind: 'text' | 'message';
	text: string;
	/**
	 * 这条消息的**正文部分**（含缩进与结尾换行，不含头部行）；只有头部时为 0 长串。
	 *
	 * 合并同一人的相邻消息时靠它接续正文。不能用 `text` 去掉第一行代替：用户名、日期、
	 * 时间三项都不显示时（`plainContentOptions`，Ctrl+V 粘贴使用这条设置），
	 * 消息块没有头部行，去掉第一行会删掉正文第一行（2026-11 报告的"粘贴后只剩一条"）。
	 */
	body: string;
	/** 这条消息的排序值（时间戳拼成的大整数）；null = 时间戳不完整，不参与排序 */
	key: number | null;
	/** 时间戳里写了日期（键是"年月日时分秒"），false 表示只有"时分秒" */
	hasDate: boolean;
	/** 这条消息真的输出了正文（只有头部行时为 false） */
	hasBody: boolean;
	/** 这条消息的发送者（识别不出时为空串）；合并同一人的相邻消息时用 */
	userName?: string;
}

/**
 * 消息排序值：把 `年月日时分秒`（或只有日期时的 `时分秒`）拼成一个大整数，直接比大小。
 *
 * 只处理**同一形状**的时间戳：整段消息都写了日期（`09-27 19:41:38`，年份按当前年补）
 * 或者整段都只有时分秒，才比得出先后；一段里混着两种形状就不排 ——
 * 缺日期的那种跨天无从判断，猜错了就是把作者的消息搬乱。
 *
 * @param withDate 这条消息的时间戳里是否有日期
 */
function messageSortKey(dateVal: string, normalizedTime: string, withDate: boolean): number | null {
	const timeParts = normalizedTime.split(':');
	if (timeParts.length !== 3) return null;
	const timeNumbers = [Number(timeParts[0]), Number(timeParts[1]), Number(timeParts[2])];
	// 时分秒最多两位（补零后是 2 位）；不是数字就当这条消息没有键
	if (timeNumbers.some(n => !Number.isInteger(n) || n < 0 || n > 99)) return null;

	let numbers = timeNumbers;
	if (withDate) {
		const dateParts = dateVal.split('/');
		if (dateParts.length !== 3) return null;
		const year = Number(dateParts[0]);
		const month = Number(dateParts[1]);
		const day = Number(dateParts[2]);
		// 年份是四位（`2024`），月日补零后两位
		if (!Number.isInteger(year) || year < 0 || year > 9999) return null;
		if ([month, day].some(n => !Number.isInteger(n) || n < 0 || n > 99)) return null;
		numbers = [year, month, day, ...timeNumbers];
	}

	let key = 0;
	for (const n of numbers) key = key * 100 + n;
	return key;
}

/**
 * 把**相邻消息**按时间先后重排。
 *
 * ## 为什么需要这一步
 *
 * 粘贴顺序不一定等于聊天窗口里的先后：QQ / 微信 一次选多条复制时，
 * 后一条（常常是图片）可能先生效、前一条（文字）位于它下面 ——
 * 用户看到的就是"图片执行到上一条文字的上方"，而时间戳明明写着文字在前。
 * 排版时手里正好有每条消息的时间戳，同时把顺序摆正是这里的职责。
 *
 * ## 为什么只排"相邻"的
 *
 * 段与段之间可能夹着作者自己的正文（`03集`、`# 总结` 之类）：
 * 那段正文没法判断该跟着谁走，把它一起搬走只会破坏笔记。
 * 所以**中间夹着非空白内容的段一律不动** —— 排序只在
 * "消息 + 纯空白 + 消息 + …" 这种连续段内做。
 *
 * 段里的时间戳必须**形状一致**才排：全带日期，或全不带（只有时分秒）。
 * 一段里混着两种形状（`09-27 19:41:38` 与 `19:41:38`）就不排 ——
 * 缺日期的那种跨天无从判断，猜错了就是把作者的消息搬乱。
 *
 * @param blocks 输出块（原地重排其中消息块的位置）
 */
function sortAdjacentMessages(blocks: OutputBlock[]): OutputBlock[] {
	const ordered: OutputBlock[] = [];
	let i = 0;

	while (i < blocks.length) {
		if (blocks[i]?.kind !== 'message') {
			ordered.push(blocks[i]!);
			i++;
			continue;
		}

		// 从这条消息开始，往后收集"消息之间只夹空白"的连续段
		let end = i + 1;
		while (end < blocks.length) {
			const next = blocks[end]!;
			if (next.kind === 'message') { end++; continue; }
			// 空白块后面必须还是消息，段才继续；否则段到此为止
			if (next.text.trim() !== '') break;
			if (blocks[end + 1]?.kind !== 'message') break;
			end++;
		}

		// 段尾紧贴着正文（中间既没有空行、那段文字也不是从新行开始的）时整段不动：
		// 那段文字多半是这条消息正文的延续（正文边界没能把它包含进去，例如紧跟在后面的时间戳残片），
		// 排序会把别人的消息插到它前面，把它跟自己的消息拆开；而且"谁在最后"一变，
		// 下一次排版对这条消息的取法也跟着变，宁可保持原样。
		// 判据是"这段正文的第一个非空白字符前面有没有换行"：有换行就是另起一行（笔记正文），
		// 没有换行才是紧贴在前一条消息尾部的东西。
		let gluedToText = false;
		for (let k = end; k < blocks.length; k++) {
			const block = blocks[k]!;
			if (block.kind === 'message') break;       // 后面的消息与本段无关
			if (block.text.trim() === '') continue;    // 纯空白块（空行）不算贴着正文
			const leadingWhitespace = /^\s*/.exec(block.text)?.[0] ?? '';
			gluedToText = !leadingWhitespace.includes('\n');
			break;
		}
		if (gluedToText) {
			for (let k = i; k < end; k++) ordered.push(blocks[k]!);
			i = end;
			continue;
		}

		const messagePositions: number[] = [];
		for (let k = i; k < end; k++) {
			if (blocks[k]?.kind === 'message') messagePositions.push(k);
		}
		const run = messagePositions.map(position => blocks[position]!);

		// 整段都要有键，而且形状一致（全带日期或全不带）才排序
		const dated = run.filter(block => block.hasDate).length;
		if (run.length > 1 && (dated === 0 || dated === run.length) && run.every(block => block.key !== null)) {
			// Array.prototype.sort 是稳定排序：时间相同的消息保持原有先后
			const sorted = [...run].sort((a, b) => (a.key as number) - (b.key as number));
			messagePositions.forEach((position, index) => { blocks[position] = sorted[index]!; });
		}

		for (let k = i; k < end; k++) ordered.push(blocks[k]!);
		i = end;
	}

	return ordered;
}

/**
 * 从 `index` 往后看：下一个"有内容"的块是不是消息（中间只允许再夹纯空白块）。
 *
 * 用来判断一段空白是不是"两条消息之间的分隔" —— 只有这种空白才归
 * 「消息之间插入空行」总开关管；夹着作者正文的空白原样保留。
 */
function nextNonBlankIsMessage(blocks: OutputBlock[], index: number): boolean {
	for (let i = index + 1; i < blocks.length; i++) {
		const block = blocks[i];
		if (!block) continue;
		if (block.kind === 'message') return true;
		if (block.text.trim() !== '') return false;
	}
	return false;
}

/**
 * 同一个人连发的相邻消息合并成一条：只留第一条的头部，后面的正文接在它下面。
 *
 * 两条消息之间只有纯空白（空行）时照样合并 —— QQ / 微信 复制出来的记录常常在消息之间带空行；
 * 中间夹着作者正文（非空白的 text 块）时不合并，那说明两条消息之间隔着笔记内容。
 * 识别不出用户名（`userName` 为空）的消息不参与合并。
 *
 * 接续的是 `block.body`（记录下来的正文），**不是** `text` 去掉第一行：头部三关全关时
 * （Ctrl+V 的纯内容格式）消息块没有头部行，按"切掉第一行"处理会把正文全部删掉。
 */
function mergeSameUserMessages(blocks: OutputBlock[]): OutputBlock[] {
	const merged: OutputBlock[] = [];
	for (const block of blocks) {
		if (block.kind === 'text') {
			// 先照原样留着；后面若接上同一人的消息，再把它一起去掉
			merged.push(block);
			continue;
		}

		// 往回跳过纯空白块，找上一条真正的消息
		let lastIndex = merged.length - 1;
		while (
			lastIndex >= 0 &&
			merged[lastIndex]!.kind === 'text' &&
			merged[lastIndex]!.text.trim() === ''
		) {
			lastIndex--;
		}
		const last = merged[lastIndex];

		if (
			last !== undefined &&
			last.kind === 'message' &&
			block.userName !== undefined &&
			block.userName !== '' &&
			last.userName === block.userName
		) {
			// 同一人：去掉中间那些纯空白，后一条的正文接上去
			merged.splice(lastIndex + 1);
			last.text = last.text.replace(/\n+$/, '\n') + block.body;
			last.body = last.body + block.body;
			last.hasBody = last.hasBody || block.hasBody;
			continue;
		}

		merged.push({ ...block });
	}
	return merged;
}

/**
 * 修复聊天记录排版。
 *
 * @param rawContent 笔记原始内容
 * @param options 排版选项（用户名/日期/时间开关、缩进、图片位置、相邻消息排序）
 * @param now 用于补全缺失日期的"当前时间"，仅在原文没有日期时使用
 * @returns 排版后的内容；无时间戳锚点或无需改动时原样返回
 */
export function formatChatLog(
	rawContent: string,
	options: ChatLogOptions,
	now: Date = new Date()
): string {
	const currentYear = now.getFullYear().toString();

	const anchors = findTimeAnchors(rawContent);

	// 没有时间戳锚点 = 识别不出这是聊天记录（头部信息可能已被隐藏或删掉）：原样返回。
	// 只有确定是聊天记录时才动手排版 —— 不猜格式，猜错会把用户原文改坏，而且不可逆。
	if (anchors.length === 0) return rawContent;

	// 仅在隐藏用户名时需要识别"无用户名头部"：显示用户名时头部自带用户名，不存在歧义
	const detectUsernameLessHeader = !options.showUsername;

	// 发言者名单：引用行只在这些人里认没写 `说` 的 `名字：内容` 写法
	const speakers = collectSpeakerNames(rawContent, anchors);

	// 预先判定每个时间戳是否为"无用户名头部"，正文边界计算也要用到
	const headerLineStarts: number[] = anchors.map(a =>
		detectUsernameLessHeader ? findUsernameLessHeaderLine(rawContent, a.start, a.end) : -1
	);

	// 图片链接区间：候选用户名若位于其中，说明是图片路径片段
	const imageRanges = collectImageRanges(rawContent);

	// 归一化图片顺序选项，兼容 data.json 中被手工改成非法值的情况
	const imageOrder: ChatImageOrder =
		options.imageOrder === 'above' || options.imageOrder === 'below' ? options.imageOrder : 'keep';

	// 输出按"块"收集：一条消息一块（带时间键，便于稍后排序），消息之间的零散文本各自成块
	const blocks: OutputBlock[] = [];
	/** 正在拼装的消息块（头部 + 正文）；拼完由 flushMessage 并入 blocks */
	let currentMessage = '';
	/** 前面那块消息的正文部分（`currentMessage` 去掉头部行），合并同一人的消息时用 */
	let currentBody = '';
	let currentKey: number | null = null;
	let currentHasDate = false;
	let currentHasBody = false;
	let currentUserName = '';

	/** 当前输出的末尾（正在拼装的消息优先） */
	const tail = (): string =>
		currentMessage || (blocks.length > 0 ? blocks[blocks.length - 1]!.text : '');
	const pushText = (text: string): void => {
		if (text) blocks.push({ kind: 'text', text, body: '', key: null, hasDate: false, hasBody: false });
	};
	const ensureTrailingNewline = (): void => {
		if (currentMessage) {
			if (!currentMessage.endsWith('\n')) currentMessage += '\n';
			return;
		}
		const last = blocks[blocks.length - 1];
		// 还没有任何输出时什么都不做 —— 与原实现 `result.length > 0` 的判断一致
		if (last && !last.text.endsWith('\n')) last.text += '\n';
	};
	const flushMessage = (): void => {
		if (currentMessage) {
			blocks.push({
				kind: 'message',
				text: currentMessage,
				body: currentBody,
				key: currentKey,
				hasDate: currentHasDate,
				hasBody: currentHasBody,
				userName: currentUserName,
			});
		}
		currentMessage = '';
		currentBody = '';
		currentKey = null;
		currentHasDate = false;
		currentHasBody = false;
		currentUserName = '';
	};

	let lastProcessedIndex = 0;

	for (let i = 0; i < anchors.length; i++) {
		const anchor = anchors[i];
		const nextAnchor = anchors[i + 1];
		if (!anchor) continue;

		const textBefore = rawContent.substring(lastProcessedIndex, anchor.start);
		const userMatch = textBefore.match(USER_BEFORE_ANCHOR_RE);

		// 本条消息的头部信息：用户名 + 头部之前需要原样保留的文本终点
		let userName = "";
		let fragmentEnd = -1;

		const headerLineStart = headerLineStarts[i] ?? -1;

		if (headerLineStart >= 0) {
			// 无用户名头部（本插件隐藏用户名后的排版结果）：整行时间戳，前面全部原样保留
			fragmentEnd = headerLineStart;
		} else if (userMatch && userMatch[1]) {
			const candidateStart = lastProcessedIndex + (userMatch.index ?? 0);
			// 位于图片链接内部的候选属于图片路径片段，不能当作用户名（否则图片链接会被切断）
			if (!overlapsImageToken(imageRanges, candidateStart, candidateStart + userMatch[1].length)) {
				userName = userMatch[1].trim();
				// 头部行自己的缩进不留进正文，否则两条消息之间会多出一行纯空白
				fragmentEnd = skipIndentBefore(rawContent, candidateStart);
			}
		}

		if (fragmentEnd < 0) {
			// 无用户名可识别：保持原样，避免误伤笔记正文。
			// 同样要做换行抵消 —— 否则上一段输出末尾的换行与本段开头的空行会叠加，
			// 每执行一次就多出一个空行（无上限增长）。
			let verbatim = rawContent.substring(lastProcessedIndex, anchor.end);
			if (verbatim.startsWith('\n') && tail().endsWith('\n')) {
				verbatim = verbatim.substring(1);
			}
			pushText(verbatim);
			lastProcessedIndex = anchor.end;
			continue;
		}

		// 1. 提取当前聊天记录之前的文本（笔记、空行等）
		//
		// fragmentEnd 可能退到 lastProcessedIndex 之前：多条消息写在同一行、之间只隔一个
		// 空格时（QQ 直接粘贴的常见形态），那截空格已被上一条的正文 trim 掉，
		// 而 skipIndentBefore 会退到它前面。`substring` 在 start > end 时**会自动交换两个参数**
		// （不像 slice 返回空串），于是这里会漏出一个"只剩空格"的行 —— 再经空格排版
		// 变成真正的空行，也就是"选了不插空行却仍然有空行"的来源。
		// 被退掉的那截已经被前面的正文消费过，退不回去就是空串。
		let fragment = rawContent.substring(lastProcessedIndex, Math.max(lastProcessedIndex, fragmentEnd));

		// 核心修复1：重叠换行抵消（防止多次运行导致换行符堆叠生长）
		if (fragment.startsWith('\n') && tail().endsWith('\n')) {
			fragment = fragment.substring(1);
		}

		// 中间夹着笔记正文时，这一块不是空白 —— 排序会因此跳过它所在的段
		pushText(fragment);

		// 确保聊天记录标题独占一行
		if (blocks.length > 0 && !tail().endsWith('\n')) {
			ensureTrailingNewline();
		}

		// 2. 归一化日期与时间
		const rawTime = anchor.text.trim().replace(/-/g, '/');
		const timePartMatch = rawTime.match(/(\d{1,2}:\d{2}:\d{2})$/);
		const datePartStr = rawTime.replace(/\s*(\d{1,2}:\d{2}:\d{2})$/, "").trim();

		let dateVal = datePartStr;
		if (!dateVal) {
			dateVal = `${currentYear}/${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getDate().toString().padStart(2, '0')}`;
		} else if (dateVal.split('/').length === 2) {
			dateVal = `${currentYear}/${dateVal}`;
		}

		const dParts = dateVal.split('/');
		if (dParts.length === 3) {
			const y = (dParts[0]?.length === 2 ? `20${dParts[0]}` : dParts[0]) || currentYear;
			const mm = (dParts[1] || "").padStart(2, '0');
			const dd = (dParts[2] || "").padStart(2, '0');
			dateVal = `${y}/${mm}/${dd}`;
		}

		const timeVal: string = (timePartMatch && timePartMatch[1]) ? timePartMatch[1] : "00:00:00";
		const tParts = timeVal.split(':');
		const normalizedTime = `${(tParts[0] || "00").padStart(2, '0')}:${(tParts[1] || "00").padStart(2, '0')}:${(tParts[2] || "00").padStart(2, '0')}`;

		// 按设置拼装头部（用户名/日期/时间可分别关闭；全关时不输出头部行）
		const headerText = buildHeaderLine(userName, dateVal, normalizedTime, options);
		if (headerText) currentMessage += `${headerText}\n`;

		// 排序值：`09-27 19:41:38` 这种带日期的按"年月日时分秒"比，
		// 只有 `19:41:38` 的按"时分秒"比（两种形状不在同一段里混着比，见 messageSortKey）
		currentHasDate = datePartStr !== '';
		currentKey = messageSortKey(dateVal, normalizedTime, currentHasDate);

		// 3. 正文边界计算：同时去掉笔记里的空行
		let boundary: number;
		const searchStart = anchor.end;

		if (nextAnchor) {
			const nextHeaderLineStart = headerLineStarts[i + 1] ?? -1;
			let maxOffset: number;

			if (nextHeaderLineStart >= 0) {
				// 下一条是无用户名头部：两者之间的文本全部属于本条正文，
				// 不能再用用户名启发式切分（否则正文末行会被当成下一条的用户名）
				maxOffset = nextHeaderLineStart - searchStart;
			} else {
				const midText = rawContent.substring(searchStart, nextAnchor.start);
				const nextUserMatch = midText.match(USER_BEFORE_ANCHOR_RE);
				let candidateOffset = nextUserMatch ? (nextUserMatch.index ?? midText.length) : midText.length;

				// 候选位于图片链接内部时不能作为正文终点，否则图片链接会被切断
				if (nextUserMatch && nextUserMatch[1] &&
					overlapsImageToken(
						imageRanges,
						searchStart + candidateOffset,
						searchStart + candidateOffset + nextUserMatch[1].length
					)) {
					candidateOffset = midText.length;
				}
				maxOffset = candidateOffset;
			}

			const potentialContent = rawContent.substring(searchStart, searchStart + maxOffset);
			const doubleNewline = potentialContent.match(/\n\s*\n/);

			if (doubleNewline && doubleNewline.index !== undefined) {
				boundary = searchStart + doubleNewline.index;
			} else {
				boundary = searchStart + maxOffset;
			}
		} else {
			// 末条消息：正文一直取到文末（遇到空行就停在空行前）—— 与其它消息**同一条规矩**：
			// 正文只在空行处结束。
			//
			// 本段代码原先是"只取到第一个换行"，续行以顶格的原文留在消息外面。可末条消息的正文本来就
			// 常常不止一行（"两张图一行 + 一段话"、"多行正文"都是这个形状），于是第二行起
			// **不带缩进**地留在消息外面 —— 2026-09 用户报告的"最后一句话没有正确缩进"。
			// 当时那么写是为了"防止跳过同行的文字"（时间戳后面直接跟正文时不要整条丢掉），
			// 现在取到文末同样满足这一点，而且与 `bodyClean` 的 `trim()` 配合得当。
			const potentialContent = rawContent.substring(searchStart);
			const doubleNewline = potentialContent.match(/\n\s*\n/);

			if (doubleNewline && doubleNewline.index !== undefined) {
				boundary = searchStart + doubleNewline.index;
			} else {
				boundary = rawContent.length;
			}
		}

		// 4. 提取正文，按需去掉 @ 提及、调整图文顺序并施加缩进
		const bodyRaw = rawContent.substring(anchor.end, boundary);
		let bodyClean = bodyRaw.replace(/^[:：]\s*/, "").trim();
		// @ 提及是 QQ / 微信 的回复标记，昵称在笔记里指不到具体的人 —— 开了开关就删掉
		if (options.stripMentions) bodyClean = stripMentions(bodyClean, options.mentionNames ?? []);

		if (bodyClean) {
			let lines = bodyClean.split('\n').map(line => line.trim());
			// 引用行排成 `名字：内容` 的行内代码（与 Bangumi 讨论调用同一份规则）
			lines = lines.map(line => formatQuoteLine(line, speakers));
			// 图片与文字在同一行时先分成多行，图片位置设置只影响先后顺序（见 splitImageLines）
			lines = splitImageLines(lines);
			if (imageOrder !== 'keep') {
				lines = reorderImages(lines, imageOrder);
			}
			// 正文单独留一份（带缩进、带结尾换行）：合并同一人的消息时直接接这一部分，
			// 不靠"切掉 text 的第一行"去猜头部（头部可能被关掉，见 OutputBlock.body）
			const bodyText = lines.map(line => `${options.indent}${line}`).join('\n') + '\n';
			currentBody += bodyText;
			currentMessage += bodyText;
			currentHasBody = true;
		} else if (!tail().endsWith('\n')) {
			ensureTrailingNewline();
		}

		lastProcessedIndex = boundary;
		currentUserName = userName;
		flushMessage();
	}

	if (lastProcessedIndex < rawContent.length) {
		const remaining = rawContent.substring(lastProcessedIndex);
		if (remaining.startsWith('\n') && tail().endsWith('\n')) {
			pushText(remaining.substring(1));
		} else {
			pushText(remaining);
		}
	}

	// 相邻消息按时间先后重排：粘贴顺序有时与聊天窗口里的先后不一致，
	// 后一条（常常是图片）先生效、前一条（文字）位于下面 —— 见 sortAdjacentMessages
	const sorted = options.sortByTime === false ? blocks : sortAdjacentMessages(blocks);

	// 同一个人连发的相邻消息合并成一条（只留第一条的头部）—— 见 mergeSameUserMessages
	const ordered = options.mergeSameUser === false ? sorted : mergeSameUserMessages(sorted);

	// 拼成最终文本。"消息之间留不留空行"按**重排后**的相邻关系处理，
	// 否则排序换个顺序就会把分隔空行留错地方。
	//
	// 「消息之间插入空行」是总开关（与头部信息开不开无关）：
	// - 关（默认）：两条相邻消息之间一个空行都不留 —— 源文里带的空行一并去掉，
	//   这些消息本来就由头部或缩进分开，用户要的是"消息紧挨着"；
	// - 开：相邻消息之间恰好留一行（源文里空了几行也只留一行）。
	//
	// 中间夹着作者正文时不算"相邻消息"，该处空白原样保留；两条消息里只要有一条
	// 没有正文（只有头部行）也不补 —— 没有正文就没有"分隔两段正文"这回事。
	let result = '';
	/** 上一条输出的是消息 */
	let previousWasMessage = false;
	/** 上一条输出的消息带了正文 */
	let previousWasBody = false;

	/** 补一个空行（结果末尾已经是一行完整内容时才补） */
	const ensureBlankLine = (): void => {
		if (result === '') return;
		if (!result.endsWith('\n')) result += '\n';
		if (!result.endsWith('\n\n')) result += '\n';
	};

	for (let i = 0; i < ordered.length; i++) {
		const block = ordered[i];
		if (!block) continue;

		if (block.kind === 'text') {
			// 夹在两条消息之间的纯空白（空行）：归总开关管，这里直接丢掉，
			// 需要空行时由下面"看到下一条消息"的那一步补（那时才知道它有没有正文）
			if (previousWasMessage && block.text.trim() === '' && nextNonBlankIsMessage(ordered, i)) {
				continue;
			}
			result += block.text;
			// 中间夹着笔记正文，下一条消息不算是紧邻上一条消息
			previousWasMessage = false;
			previousWasBody = false;
			continue;
		}

		// 两条消息相邻：关掉开关时这些消息至少要各占一行（源文里那点空白已经被丢掉），
		// 打开时补一个空行 —— 两种情况都不会让上一条的正文与下一条的头部处在同一行。
		if (previousWasMessage && !result.endsWith('\n')) result += '\n';
		if (options.blankLineBetweenMessages && previousWasBody && block.hasBody) ensureBlankLine();

		result += block.text;
		previousWasMessage = true;
		previousWasBody = block.hasBody;
	}

	return result;
}
