/**
 * 「一段内容在笔记里的上下文缩进」。
 *
 * 用在哪：**粘贴聊天记录自动修复**与**排版选中内容**（`tasks.ts` 的 `typesetEditorRange`）。
 * 两者都只把粘贴范围或选中范围的文字交给排版流水线，而流水线只看这段文字本身
 * —— 排版流水线不知道这段文字位于笔记的哪一层，因此有两个问题：
 *
 * 1. **缩进不一致上下文**：在列表项里按回车（Obsidian 自动缩进 2 格）后粘贴，第一行位于光标所在列，
 *    后面几行却从第 0 列开始；排版结果的缩进与上下文不一致。
 * 2. **接缝多出空行**：排版结果最后总会带一个换行（消息正文按行收尾），写回编辑器时
 *    与后面的内容一拼就多出一个空行 —— 粘贴块与上下文之间凭空多了一行。
 *
 * 这个模块只做几件纯函数的事：**算出该范围使用的缩进前缀**（`resolveRangeIndent`）、
 * **排版前把原本那一层缩进去掉**（`dedentBy`）、**排完版把整块放到光标那一层**（`placeBlockAt`）、
 * **把整块平移到某一层**（`shiftBlockTo`：粘贴范围不像聊天记录时只执行这一步）、
 * **把首尾换行数还原成粘贴前的换行结构**（`keepEdgeNewlines`）。顺序不能换：先去后放，
 * 否则"排完版再去掉"会连流水线自己写的缩进一起去掉（光标缩进与正文缩进都是 tab 时就是这条踩的坑）。
 *
 * ## 缩进按谁算：缩进按光标所在层计算
 *
 * 按**光标（选区起点）处的"续行前缀"**算：行首的空白与 `>` 链（`> `、`  > `）。
 * 光标位于第几层，该范围就排在第几层 —— 与编辑器自动缩进的结果一致：在列表项里按回车后粘贴，
 * 整块都留在列表项里；在引用块里粘贴，每一行都带 `>`。
 *
 * **不参考上下文的其它行**：那是猜。用户把光标放在哪一列是明确的意思，拿上下相邻行的缩进去
 * 否掉它（"上下都是顶格，所以你也不许缩进"）只会让结果莫名其妙 —— 2026-09 先加过后又撤掉。
 *
 * 前缀前面已经有正文时（`- 记录：|`、`前面一句话 |`）没有可用的缩进参照，该范围保持顶格 ——
 * 猜"该不该另起一行"只会把用户自己写的行拆坏（宁可不动，见 `structure.chat-log` 的取舍）。
 */

/**
 * 行首的"续行前缀"：整段只由空白与 `>`（可跟一格空格）组成时返回它，否则返回 null。
 *
 * - 返回 null：光标前面已经有正文或列表符号（`- 记录：|`、`前面一句 |`）——
 *   粘贴范围不从行首开始，没有可用的缩进参照；
 * - 返回 `''`：顶格；
 * - `>` 一律归一成 `> `（与本插件的标记排版同一条规矩）。
 */
export function continuationPrefix(linePrefix: string): string | null {
	let out = '';
	let i = 0;
	while (i < linePrefix.length) {
		const char = linePrefix.charAt(i);
		if (char === ' ' || char === '\t') {
			out += char;
			i++;
			continue;
		}
		if (char === '>') {
			out += '> ';
			i++;
			if (linePrefix.charAt(i) === ' ' || linePrefix.charAt(i) === '\t') i++;
			continue;
		}
		return null;
	}
	return out;
}

/**
 * 一行**行首**那一截"续行前缀"（原样，不做归一）：从行首读到第一个既不是空白、也不是 `>` 的字符。
 *
 * 与 `continuationPrefix` 的区别：那个取的是光标之前的这段文字，要求整段都是前缀；这个处理的是
 * **一整行**（后面还跟着正文），只读行首那一截。`shiftBlockTo` 去掉首行用的就是它 ——
 * 引用里的首行前面那截是 `> `，只去空白的话 `>` 会留下、前缀又加一层（见 `shiftBlockTo`）。
 */
function leadingContinuationPrefix(line: string): string {
	let index = 0;
	while (index < line.length) {
		const char = line.charAt(index);
		if (char !== ' ' && char !== '\t' && char !== '>') break;
		index++;
	}
	return line.substring(0, index);
}

/** 两段文本的共同开头 */
function sharedPrefix(a: string, b: string): string {
	let i = 0;
	while (i < a.length && i < b.length && a.charAt(i) === b.charAt(i)) i++;
	return a.substring(0, i);
}

/**
 * 这一部分**自己**各行共有的行首缩进（纯空白）。
 *
 * 两处用得上：选区（缩进常常已经包含在选区里，那就按自身这一层来）与排版结果
 * （整块自己的那一层，见 `placeBlockAt`）。各行不一致（例如只有第一行带缩进）时返回 ''。
 */
export function commonIndent(text: string): string {
	let common: string | null = null;
	for (const line of text.split('\n')) {
		if (line.trim() === '') continue;
		const indent = /^[ \t]*/.exec(line)?.[0] ?? '';
		common = common === null ? indent : sharedPrefix(common, indent);
	}
	return common ?? '';
}

export interface RangeIndent {
	/** 要加到这一部分每一行前面的前缀；`''` = 不缩进（整块顶格） */
	prefix: string;
	/**
	 * 这一部分原本的缩进（决定 `prefix` 的那一层）。
	 * 排版**之前**要先用 `dedentBy` 把它从行首去掉：流水线不支持识这一层，
	 * 留着它就会与"消息正文缩进"叠在一起（见 `dedentBy` 的说明）。
	 */
	baseIndent: string;
	/** 替换范围的起点：起始行已有的结构前缀会被一起覆盖重写（只覆盖空白与 `>` 链） */
	from: number;
}

/**
 * 算出 `[from, to)` 这一部分该用的缩进前缀，以及替换范围该从哪儿开始。
 *
 * @param document 编辑器里的整篇内容（偏移按它算）
 * @param from 这一部分在文档里的起点（粘贴起点 / 选区起点）
 * @param to 这一部分的终点（粘贴后的光标处 / 选区终点）
 */
export function resolveRangeIndent(document: string, from: number, to: number): RangeIndent {
	const start = Math.max(0, Math.min(from, document.length));
	const end = Math.max(start, Math.min(to, document.length));
	if (end <= start) return { prefix: '', baseIndent: '', from: start };

	// 这一部分自己已有的缩进（选区常见：缩进已经在选区里）
	const own = commonIndent(document.substring(start, end));

	const lineStart = document.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
	const structural = continuationPrefix(document.substring(lineStart, start));

	// 光标前已经有正文 / 列表符号：取不到结构前缀，保持顶格
	if (structural === null) return { prefix: own, baseIndent: own, from: start };
	// 缩进已经在这一部分里（选区）：按自身那一层，别照光标位置重算
	if (own !== '') return { prefix: own, baseIndent: own, from: lineStart };

	// 缩进按光标所在层计算
	return { prefix: structural, baseIndent: structural, from: lineStart };
}

/**
 * 把这一部分原本那一层缩进从每行行首去掉 —— 排版**之前**做，让流水线看到的是"顶格的这部分文字"。
 *
 * ## 为什么必须在排版之前去掉
 *
 * 去掉的那一层要等排完版再加回去（`applyIndentPrefix` 的 `prefix`）。如果反过来"排完版再去掉"，
 * 就会把流水线自己写出来的缩进一起去掉 —— 最典型的是**光标处的缩进与「消息正文缩进」用同一个字符**
 * （都用 tab）时：正文行是 `\t你好`，前缀也是 `\t`，去掉再补回去等于占用正文那一格
 * （2026-09 用户报告的"1 层缩进粘贴后还是 1 层、0 层却变成 1 层"）。
 *
 * @param baseIndent 整段共有的那一层缩进（`commonIndent` 的结果），每行都确实带着它
 */
export function dedentBy(text: string, baseIndent: string): string {
	if (baseIndent === '' || text === '') return text;
	return text
		.split('\n')
		.map(line => (line.startsWith(baseIndent) ? line.substring(baseIndent.length) : line))
		.join('\n');
}

/** 给这一部分每一行加前缀；空行不加（免得留下只有空白的行） */
export function applyIndentPrefix(text: string, prefix: string): string {
	if (prefix === '' || text === '') return text;
	return text.split('\n').map(line => (line.trim() === '' ? line : prefix + line)).join('\n');
}

/**
 * 把排版结果整块放到 `prefix` 这一层 —— **块的缩进就是这一层，不再往上加**。
 *
 * 先去掉整块自己共有的那一层缩进（`commonIndent`），再加上前缀：于是块的**第一行位于光标所在列**，
 * 块内部的相对缩进原样保留（有头部行时，正文比头部深一格；没有头部行、整块都是正文时，
 * 正文那一格就并入光标这一层 —— 这正是"光标缩进是多少，粘完就是多少"，2026-09 用户报告的
 * "稳定多一层"）。
 *
 * ⚠️ 前缀按"前缀 + 原文"直接相加时，正文行自己已经带着「消息正文缩进」，
 * 加出来就永远比光标处多一层。
 */
export function placeBlockAt(text: string, prefix: string): string {
	return applyIndentPrefix(dedentBy(text, commonIndent(text)), prefix);
}

/**
 * 整块**平移到** `prefix` 这一层：先去掉**首行行首那一整截前缀**（空白 + `>` 链），再给每一行加前缀。
 *
 * 与 `placeBlockAt` 只差一处：去掉的是**首行**的前缀，不是"各行共有的那一层"。
 * 粘贴进来的这一部分正好是"首行在光标那一列、其余行顶格"：它前面那截前缀在段外，
 * 段内各行共有的缩进是空串 —— 用 `placeBlockAt` 的话一个字符都不会去掉，首行会被加出两层。
 * 而首行那一截表示该范围的当前缩进层；按它去掉，再按光标所在层加上，就放到正确位置。
 *
 * ⚠️ 去掉的必须是**整截**前缀，不能只去空白：在 `> ` 引用里粘贴时，首行前面那截是 `> `、不是空白，
 * 只去空白的话 `>` 留在首行、外面又加一层 `> `，就成了 `> > `；多段粘贴时只有首行翻倍
 * （续行本来顶格，加一层正好），看着像"第一段多一层"（2026-11 用户报告的）。
 * 两级引用同理，会翻成 `> > > > `。
 *
 * **幂等**：重复执行结果一样（第二次的首行前缀就是 `prefix`，去掉再加回来还是它）。
 *
 * @param prefix 目标那一层的前缀；空串 = 这一部分不动
 */
export function shiftBlockTo(text: string, prefix: string): string {
	if (prefix === '' || text === '') return text;
	const firstLine = text.split('\n')[0] ?? '';
	return applyIndentPrefix(dedentBy(text, leadingContinuationPrefix(firstLine)), prefix);
}

/**
 * 接缝处理：把排版结果**首尾的换行数**还原成原文的换行结构。
 *
 * 排版流水线给聊天记录收尾时总会补一个换行，写回编辑器时与后面的内容一拼就多出一个空行
 * （粘贴块与下文之间凭空多一行）。粘贴进来的这一部分本来有没有换行、有几个，
 * 由原文说了算 —— 排版只改中间的内容，不改变这一部分与上下文的接缝。
 */
export function keepEdgeNewlines(original: string, formatted: string): string {
	if (formatted === '') return formatted;
	const lead = /^\n*/.exec(original)?.[0].length ?? 0;
	const trail = /\n*$/.exec(original)?.[0].length ?? 0;
	const core = formatted.replace(/^\n+/, '').replace(/\n+$/, '');
	if (core === '') return '\n'.repeat(lead + trail);
	return '\n'.repeat(lead) + core + '\n'.repeat(trail);
}
