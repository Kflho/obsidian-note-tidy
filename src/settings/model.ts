import { resolveIndent } from '../text/chat-log';
import type { ChatImageOrder, ChatIndent } from '../text/chat-log';
import { DEFAULT_BANGUMI_OPTIONS } from '../text/bangumi';
import type { BangumiOptions } from '../text/bangumi';
import { DEFAULT_LEADING_INDENT_MODE } from '../text/indent';
import type { LeadingIndentMode } from '../text/indent';
import { DEFAULT_SPACING_OPTIONS, resolveCjkDigitMode, resolveSpacingMode } from '../text/spacing';
import type { SpacingOptions } from '../text/spacing';
import { convertPlanFrom } from '../image/convert';
import type { ConvertPlan } from '../image/convert';
import { pastedImageSizeOptions } from '../image/size';
import type { ImageSizeOptions } from '../image/size';

/**
 * 插件设置的**数据模型**：字段定义、默认值、以及"设置 → 各功能选项"的转换。
 *
 * 面板怎么渲染不在这里（见 fields/ 与 tab.ts）；这里只回答"有哪些设置、默认是多少"。
 */

export interface ImageTransferSettings {
	attachmentLocation: string;
	customAttachmentFolder: string;
	imageNamePreset: string;
	renameLinkFormat: string;
	/**
	 * 导入的图片转成目标格式（用插件自带的 canvas 编码器，见 `image/convert.ts`）。
	 *
	 * 关掉就按原格式导入（图片照进仓库，只是不动格式）。
	 */
	convertImportedImages: boolean;
	/**
	 * 图片格式转换的目标格式，四条路共用：导入的图片、粘贴进来的图片、
	 * `convert-images-current-note` / `convert-images-entire-vault` 两条命令，
	 * 以及「整理图片」（`tidyConvertFormat` 开着时）。
	 *
	 * `webp` / `jpg` / `png` = 自带 canvas 编码器；`pngquant` = 交给系统里装的 pngquant
	 * 压 PNG（见 `image/pngquant.ts`；找不到它时整步不做）。
	 */
	vaultConvertFormat: string;
	/** 转换质量 `1`–`100`（默认 `'75'`）：canvas 编码器的质量参数，png / pngquant 不用它 */
	convertQuality: string;
	/** pngquant 可执行文件路径（目标格式选 pngquant 时才用；**留空＝按系统 PATH 与常见位置找**） */
	pngquantPath: string;
	/** pngquant 的质量档（`min-max`，默认 `65-80`；与 Image Converter 那一项同名同义） */
	pngquantQuality: string;
	/**
	 * 「整理图片」时是否同时把还不是目标格式的图片转换成目标格式
	 * （目标格式看 `vaultConvertFormat`，与那两条转换命令同一个开关）。
	 *
	 * 整理图片本来就是让仓库里的图片保持一致，统一格式是其中一项。
	 */
	tidyConvertFormat: boolean;
	/**
	 * 「合并重复图片」执行完是否同时清理一次"没人引用的图片"
	 * （自己实现，见 `image/unused.ts`；不依赖 Clear Unused Images）。
	 */
	autoClearUnusedImages: boolean;
	/** 在左侧栏放一个「整理图片」图标（点一下 = 转换格式 + 合并重复副本 + 清理没人引用的附件） */
	tidyImagesRibbonIcon: boolean;
	// ---- 图片大小 ----
	/** 设置图片大小的默认宽度（像素），空字符串表示不指定 */
	imageSizeWidth: string;
	/** 设置图片大小的默认高度（像素），空字符串表示按比例缩放 */
	imageSizeHeight: string;
	/** 设置图片大小时是否覆盖已有尺寸 */
	imageSizeOverwrite: boolean;
	/**
	 * 粘贴进来的图片自动套用上面的默认宽度 / 高度（与「快速设置图片大小」同一套参数）。
	 *
	 * 只处理粘贴范围：本插件接管的粘贴、其他插件存下的截图、
	 * 粘贴文本里带的图片链接都算。宽度留空（即移除尺寸）或尺寸填错时整步不动
	 * （见 `image/size.ts` 的 `pastedImageSizeOptions`）。
	 */
	autoSetImageSizeOnPaste: boolean;
	/**
	 * 在编辑器里粘贴图片文件时由本插件接管：把图片一张一张存进附件夹（名字不重复、
	 * 同时转成 `vaultConvertFormat`）并写好链接，一次粘贴多张也不会漏。
	 *
	 * 其他插件的自动粘贴并发执行，一批图同时算输出名，重名时后写的丢图，
	 * 处理见 `docs/reference_docs/rule-registry.ts` 的 `image.paste-images`。
	 * 关掉这一项就交回其他插件与 Obsidian 自己的处理，本插件只补文本与尺寸。
	 */
	takeOverImagePaste: boolean;
	// ---- 聊天记录排版 ----
	/** 是否在排版结果中保留用户名 */
	chatShowUsername: boolean;
	/** 是否在排版结果中保留日期 (YYYY/MM/DD) */
	chatShowDate: boolean;
	/** 是否在排版结果中保留时间 (HH:mm:ss) */
	chatShowTime: boolean;
	/** 正文缩进方式 */
	chatIndent: ChatIndent;
	/** 图文消息中图片相对文字的位置 */
	chatImageOrder: ChatImageOrder;
	/** 相邻消息之间是否留空行（总开关，与头部信息开不开无关）：关（默认）时源文里消息之间的空行也一并去掉 */
	chatBlankLineBetweenMessages: boolean;
	/** 相邻消息的时间戳与粘贴顺序不一致时，是否按时间先后输出 */
	chatSortByTime: boolean;
	/** 是否去掉消息正文里的 `@昵称` 提及 */
	chatStripMentions: boolean;
	/** 用户名列表：一行一个用户名，补上自动判断不了的昵称（名字中间带空格）；用户名列表之外的 @提及照样删除 */
	chatMentionNames: string;
	/** 同一个人连发多条时合并成一条（只留第一条的头部） */
	chatMergeSameUser: boolean;
	// ---- Bangumi 讨论排版 ----
	/** 用户名后是否显示楼层号（`#3` / `#3-1`） */
	bangumiShowFloor: boolean;
	/** 用户名后是否显示楼层时间（`2025-09-15 20:15`，不带秒） */
	bangumiShowTime: boolean;
	/** 是否保留用户签名（`(无可救药的百合豚)`） */
	bangumiShowSignature: boolean;
	/** 是否去掉贴贴计数与页面控件（`36 回复` / `收集` / `贴贴` / `顺序` / 块尾纯数字） */
	bangumiStripReactions: boolean;
	/** 是否去掉表情（纯文本 `(bgm38)` / 网页导入的 `img.smile`） */
	bangumiStripSmiles: boolean;
	/** 网页导入时用户名是否带主页链接（纯文本复制没有地址，只能加粗） */
	bangumiLinkUsers: boolean;
	/** 网页导入时的图片处理方式：`link` 保留远程链接 / `import` 静态图片导入仓库（GIF / 视频仍留链接） */
	bangumiImageMode: string;
	/** 网页导入时主题标题的处理：`none` 丢弃 / `heading` 插为二级标题 / `rename` 重命名当前文件 */
	bangumiTitleMode: string;
	/** 同一楼层内部段落之间是否留空行 */
	bangumiBlankLineWithinPost: boolean;
	/** 不同楼层之间是否留空行 */
	bangumiBlankLineBetweenPosts: boolean;
	/**
	 * 粘贴后自动排版粘贴范围：像聊天记录（有"用户名 + 时间戳"头部）就整段处理一次
	 * （导入外部图片与排版），不像就只把整块缩进对齐到光标所在层（正文内容不会改动）。
	 */
	autoFixChatLogOnPaste: boolean;
	/**
	 * 粘贴后把粘贴范围里的外部路径图片导入仓库：`![说明](file:///D:\图.png)` → `![[新名字]]`
	 * （按「格式转换」那一组的目标格式转码）。
	 *
	 * 与"像不像聊天记录"无关：单条 QQ 消息没有时间戳头部（"两张图 + 一段话"），
	 * 但图片仍要导入仓库，否则链接指向别人机器的绝对路径，换一台电脑就无法显示。
	 */
	autoTransferImagesOnPaste: boolean;
	// ---- 通用排版修复 ----
	/** 行首缩进修复力度：把"用空格写的缩进"改回 Tab，顺带规范引用/列表/标题标记的空白 */
	textLeadingIndentFix: LeadingIndentMode;
	/** 整理列表序号：保证每个列表的首项编号是 1 */
	listRenumber: boolean;
	/** 整理标题级别：子标题与父标题恰好差一级 */
	headingLevelFix: boolean;
	// ---- 标签与板块排版 ----
	/** 标签排版：把行内标签移到所在块的句尾，与正文空一格 */
	tagLayout: boolean;
	/** 标签排序：同一处出现的多个标签按首字母排序 */
	tagSort: boolean;
	/** 内容板块排版：按首字母对笔记各块内容排序 */
	blockSort: boolean;
	// ---- 代码格式：公式排版 ----
	/** 公式排版：整理 $$…$$ 里的 LaTeX 代码（空格、换行、缩进） */
	mathLayout: boolean;
	// ---- 排版格式：智能公式 ----
	/** 智能公式：把正文里的数学符号包成 `$…$` */
	textMathWrapSymbols: boolean;
	// ---- 排版格式：空格排版 ----
	/** 中文 ↔ 英文之间空一个字宽 */
	spacingCjkLatin: string;
	/** 中文 ↔ 数字之间：不留空格 / 空一个字宽 / 保持原样 */
	spacingCjkDigit: string;
	/** 英文 ↔ 数字之间空一个字宽 */
	spacingLatinDigit: string;
	/** 行内公式 ↔ 文字之间空一个字宽 */
	spacingMathText: string;
	/** 全角标点两侧不留空格 */
	spacingFullPunct: boolean;
	/** 半角标点 `, . ! ? :` 前不留空格、后空一格 */
	spacingHalfPunct: boolean;
	/** 括号 `()` 内侧不留空格 */
	spacingBracketInner: boolean;
	/** 数字 ↔ 单位之间空一格 */
	spacingDigitUnit: boolean;
	/** 紧跟在中文后面的半角标点换成全角 */
	spacingHalfToFullPunct: boolean;
	/** 符号自己的空格规则（逐符号：`,` `.` 后空一格、`| & →` 左右空一格、`^` 不空…） */
	spacingSymbolPad: boolean;
	/** 章节 / 课次 / 附录这类标题标记与标题内容之间空一格（`第一章矩阵` → `第一章 矩阵`） */
	spacingChapterTitle: boolean;
	// ---- 状态栏 ----
	/** 状态栏显示当前选中内容里的图片张数 */
	showSelectionImageCount: boolean;
	// ---- 右键菜单 ----
	/** 在笔记右键菜单（图片菜单 + 笔记正文菜单）里显示「复制图片（Note Tidy）」 */
	imageMenuCopyItem: boolean;
	/** 在笔记右键菜单里显示「快速设置图片大小（Note Tidy）」 */
	imageMenuQuickSizeItem: boolean;
	/** 在笔记右键菜单里显示「快速修复聊天记录（Note Tidy）」 */
	imageMenuQuickFixItem: boolean;
	/** 在笔记右键菜单里显示「排版选中内容（Note Tidy）」 */
	imageMenuTypesetItem: boolean;
	/** 在笔记右键菜单里显示「粘贴为聊天记录（Note Tidy）」 */
	noteMenuPasteChatItem: boolean;
	/** 在图片菜单里显示「管理右键菜单…（Note Tidy）」 */
	imageMenuManageItem: boolean;
	/** 在文件 / 文件夹的右键菜单里显示「图片功能」二级栏 */
	fileMenuImageSubmenu: boolean;
	/** 在文件 / 文件夹的右键菜单里显示「文本排版」二级栏 */
	fileMenuTextSubmenu: boolean;
	/** 三个右键菜单里要隐藏的项（每行 `作用域：标题`，作用域 = 图片 / 笔记 / 文件夹） */
	menuHiddenItems: string;
	/** 追加到右键菜单的命令（每行 `作用域：命令 ID`，由右键菜单管理面板维护） */
	menuAddedCommands: string;
	// ---- 复制 ----
	/** 接管 Ctrl+C：光标处 / 选中内容里有图片时复制图片文件，而不是链接文字 */
	takeOverCopyShortcut: boolean;
	// ---- 调试 ----
	/**
	 * 调试日志：开启后把粘贴与写回链路的关键步骤追加写到系统临时目录的
	 * `note-tidy-debug-<库名>.log`（见 `debug-log.ts`），默认关闭。
	 */
	debugLogEnabled: boolean;
	// ---- 本机导入接口 ----
	/**
	 * 启用本机导入接口：只监听 `127.0.0.1`，默认关闭。
	 *
	 * 开启后启动本地 HTTP 服务（`/health`、`/import`、`/tidy-images`），端口与 token
	 * 写入 data.json 的 `localApi` 字段（不是设置项，见 `api/local-api.ts`）。
	 */
	localApiEnabled: boolean;
}

export const DEFAULT_SETTINGS: ImageTransferSettings = {
	attachmentLocation: 'system',
	customAttachmentFolder: 'Attachments',
	imageNamePreset: 'Pasted image {YYYY}{MM}{DD}{HH}{mm}{ss}',
	renameLinkFormat: 'full',
	// 导入的图片转成目标格式（默认开）：外部路径图片导入仓库时同时统一格式，
	// 不转的话仓库里会累积一批 png/jpg（转码用插件自带的 canvas 编码器，不依赖别的插件）
	convertImportedImages: true,
	// 图片格式转换默认转 webp：仓库里绝大多数图片都该是 webp（省空间、Obsidian 原生支持）
	vaultConvertFormat: 'webp',
	// 质量 75：与常见的 webp 预设一致（100 省不下多少空间，太低截图上的小字会糊）
	convertQuality: '75',
	// pngquant 那两项：程序由用户装在系统里（GPL 二进制不随本插件分发），
	// 路径留空＝按 PATH 与常见安装位置自动找它
	pngquantPath: '',
	pngquantQuality: '65-80',
	// 整理时同时统一图片格式（默认开）：整理图片本来就是让仓库里的图片保持一致，
	// 格式统一是其中一项；目标格式沿用 vaultConvertFormat
	tidyConvertFormat: true,
	// 合并完同时清一遍"没人引用的图片"（默认开，自己实现，见 image/unused.ts）：
	// 与合并互补 —— 合并处理的是"同一张图存了两份"，它处理的是"一张都没人引用"
	autoClearUnusedImages: true,
	// 左侧栏图标：一键整理（图标沿用 Clear Unused Images 那个 `image-file`，方便直接换掉它那个按钮）
	tidyImagesRibbonIcon: true,
	imageSizeWidth: '100',
	imageSizeHeight: '',
	imageSizeOverwrite: true,
	// 粘贴进来的图片同时套用默认尺寸（默认开）：粘贴的多半是聊天截图，尺寸统一了笔记才整齐；
	// 只改粘贴范围，宽度留空或填错时整步跳过，撤销一次即可回退
	autoSetImageSizeOnPaste: true,
	// 粘贴图片由本插件接管（默认开）：一次粘多张时别的插件会并发重名丢图，我们一张一张来
	takeOverImagePaste: true,
	// 以下默认值与旧版本排版结果完全一致，升级后已有笔记不会被改动
	chatShowUsername: true,
	chatShowDate: true,
	chatShowTime: true,
	chatIndent: 'tab',
	chatImageOrder: 'keep',
	chatBlankLineBetweenMessages: false,
	// 粘贴顺序有时与聊天窗口里的先后不一致（一次选多条时后一条先生效），
	// 时间戳就在手边，默认按时间摆正 —— 只在相邻消息之间做，见 text/chat-log.ts
	chatSortByTime: true,
	// 去掉 @ 提及会删正文，默认关：要用的自己打开（设置 → 文本排版 → 提取为纯内容的格式）
	chatStripMentions: false,
	// 用户名列表：补上自动判断不了的昵称，其余提及照旧按空白与标点删
	chatMentionNames: '',
	// 同一个人的相邻消息合并成一条（只留第一条的头部）—— 见 text/chat-log.ts
	chatMergeSameUser: true,
	// Bangumi 讨论页：楼层号与时间默认不显示（手写笔记的样式就是只有名字与正文），
	// 贴贴与页面控件默认去掉（那是网页的装饰，不是讨论内容）
	bangumiShowFloor: DEFAULT_BANGUMI_OPTIONS.showFloor,
	bangumiShowTime: DEFAULT_BANGUMI_OPTIONS.showTime,
	bangumiShowSignature: DEFAULT_BANGUMI_OPTIONS.showSignature,
	bangumiStripReactions: DEFAULT_BANGUMI_OPTIONS.stripReactions,
	bangumiStripSmiles: DEFAULT_BANGUMI_OPTIONS.stripSmiles,
	bangumiLinkUsers: DEFAULT_BANGUMI_OPTIONS.linkUsers,
	// 网页导入的图片默认保留链接；想导入仓库的在设置里选「导入仓库」
	bangumiImageMode: 'link',
	// 主题标题默认不处理；插入标题或改文件名都在设置里选
	bangumiTitleMode: 'none',
	// 楼层内部默认紧凑；不同楼层之间默认留一行
	bangumiBlankLineWithinPost: false,
	bangumiBlankLineBetweenPosts: true,
	// 粘贴聊天记录就同时修好：默认开启（判定从宽到窄分两档 —— 带日期的"用户名 + 时间戳"头部
	// 一条就算，只有时分秒的那种要两条），不想让它自动改笔记的在设置里关掉即可，
	// 手动那条命令 / 菜单项不受影响
	autoFixChatLogOnPaste: true,
	// 粘贴进来的外链图片导入仓库（默认开）：与"像不像聊天记录"无关 ——
	// 单条 QQ 消息（"两张图 + 一段话"）本来就没有时间戳头部，图片照样得进库
	autoTransferImagesOnPaste: true,
	// 默认「保守」：能修掉聊天记录里典型的空格混排，又不会动 Markdown 列表的嵌套缩进
	textLeadingIndentFix: DEFAULT_LEADING_INDENT_MODE,
	// 序号与标题级别是「保证式」整理：只修不齐的地方（首项编号不是 1、父子标题差不止一级），
	// 已经合规的一律不动，所以默认开启
	listRenumber: true,
	headingLevelFix: true,
	// 标签与板块排序会重排正文，默认关闭；开启后「标签排版」连带按首字母排序
	tagLayout: false,
	tagSort: true,
	blockSort: false,
	// 公式排版会重写 $$…$$ 里的代码，默认关闭
	mathLayout: false,
	// 智能公式：正文里的 `矩阵 A`、`n维`、`V(F)`、`x = 0` 自动套 `$…$`
	textMathWrapSymbols: true,
	// 空格排版：文字的规则默认生效；可能误伤专有名词的两条（英文↔数字、数字↔单位）默认关
	spacingCjkLatin: DEFAULT_SPACING_OPTIONS.cjkLatin,
	spacingCjkDigit: DEFAULT_SPACING_OPTIONS.cjkDigit,
	spacingLatinDigit: DEFAULT_SPACING_OPTIONS.latinDigit,
	spacingMathText: DEFAULT_SPACING_OPTIONS.mathText,
	spacingFullPunct: DEFAULT_SPACING_OPTIONS.fullPunct,
	spacingHalfPunct: DEFAULT_SPACING_OPTIONS.halfPunct,
	spacingBracketInner: DEFAULT_SPACING_OPTIONS.bracketInner,
	spacingDigitUnit: DEFAULT_SPACING_OPTIONS.digitUnit,
	spacingHalfToFullPunct: DEFAULT_SPACING_OPTIONS.halfToFullPunct,
	spacingSymbolPad: DEFAULT_SPACING_OPTIONS.symbolPad,
	spacingChapterTitle: DEFAULT_SPACING_OPTIONS.chapterTitle,
	// 状态栏那一格只在选中内容里真的有图片时才出现，默认不开（右下角越干净越好）
	showSelectionImageCount: false,
	// 右键菜单：默认插六项（图片功能 / 文本排版 两个二级栏 + 复制图片 / 快速设置大小 /
	// 快速修复聊天记录 / 管理入口），不接管菜单，原生项都在
	imageMenuCopyItem: true,
	imageMenuQuickSizeItem: true,
	imageMenuQuickFixItem: true,
	imageMenuTypesetItem: true,
	noteMenuPasteChatItem: true,
	imageMenuManageItem: true,
	fileMenuImageSubmenu: true,
	fileMenuTextSubmenu: true,
	menuHiddenItems: '',
	menuAddedCommands: '',
	// 接管 Ctrl+C 会改掉一个用惯了的快捷键，默认不开
	takeOverCopyShortcut: false,
	// 本机导入接口会监听端口并对本机脚本开放导入能力，默认关闭
	localApiEnabled: false,
	// 调试日志会写系统临时目录，默认关闭
	debugLogEnabled: false,
}

/**
 * 把插件设置转换成空格排版选项。
 * data.json 里可能存着旧版本没有的字段或手工改坏的值，统一在这里收敛。
 */
export function getSpacingOptions(settings: ImageTransferSettings): SpacingOptions {
	return {
		cjkLatin: resolveSpacingMode(settings.spacingCjkLatin, DEFAULT_SPACING_OPTIONS.cjkLatin),
		cjkDigit: resolveCjkDigitMode(settings.spacingCjkDigit),
		latinDigit: resolveSpacingMode(settings.spacingLatinDigit, DEFAULT_SPACING_OPTIONS.latinDigit),
		mathText: resolveSpacingMode(settings.spacingMathText, DEFAULT_SPACING_OPTIONS.mathText),
		fullPunct: settings.spacingFullPunct !== false,
		halfPunct: settings.spacingHalfPunct !== false,
		bracketInner: settings.spacingBracketInner !== false,
		digitUnit: settings.spacingDigitUnit === true,
		halfToFullPunct: settings.spacingHalfToFullPunct !== false,
		symbolPad: settings.spacingSymbolPad !== false,
		chapterTitle: settings.spacingChapterTitle !== false,
	};
}

/**
 * 把插件设置转换成 Bangumi 讨论页排版选项。
 *
 * 三个"默认开"的项（签名 / 去贴贴 / 用户名链接）用 `!== false` 读：
 * 老 data.json 里没有这些字段时按默认值走，用户不用先去设置里点一遍。
 * 正文缩进与聊天记录共用「正文缩进」设置，聊天记录与发帖的格式保持一致。
 */
export function getBangumiOptions(settings: ImageTransferSettings): BangumiOptions {
	return {
		showFloor: settings.bangumiShowFloor === true,
		showTime: settings.bangumiShowTime === true,
		showSignature: settings.bangumiShowSignature !== false,
		stripReactions: settings.bangumiStripReactions !== false,
		stripSmiles: settings.bangumiStripSmiles === true,
		linkUsers: settings.bangumiLinkUsers !== false,
		blankLineWithinPost: settings.bangumiBlankLineWithinPost === true,
		blankLineBetweenPosts: settings.bangumiBlankLineBetweenPosts !== false,
		indent: resolveIndent(settings.chatIndent),
	};
}

/**
 * 把插件设置转换成图片转换计划（目标格式 + 质量），四条路共用：
 * 导入外部图片、粘贴进来的图片、两条转换命令、「整理图片」。
 *
 * 收敛逻辑在 `image/convert.ts` 的 `convertPlanFrom` 里（那边是转码器的家，
 * `image/` 不 import `settings/`，所以公共的那一半放在它那儿）。
 */
export function resolveConvertPlan(settings: {
	vaultConvertFormat: string;
	convertQuality: string;
	pngquantPath: string;
	pngquantQuality: string;
}): ConvertPlan | null {
	return convertPlanFrom(
		settings.vaultConvertFormat,
		settings.convertQuality,
		settings.pngquantPath,
		settings.pngquantQuality
	);
}

/**
 * 粘贴后自动处理的项（设置面板「图片 → 粘贴」那一组）。
 *
 * 三项各自受自己的开关控制，互不牵连；处理规则见 `docs/reference_docs/rule-registry.ts` 的
 * `cross.auto-fix-paste`。
 */
export interface PasteFixPlan {
	/** 导入外部图片：粘贴范围里的外部路径图片复制进仓库、换成内部链接（`autoTransferImagesOnPaste`） */
	transfer: boolean;
	/** 排版：像聊天记录就整段排版，不像就只把整块缩进对齐到光标所在层（`autoFixChatLogOnPaste`） */
	typeset: boolean;
	/** 套用默认尺寸（`autoSetImageSizeOnPaste` → `pastedImageSizeOptions`）；`null` 表示不做这一步 */
	size: ImageSizeOptions | null;
}

/** 三项全部关闭时返回 null：本次粘贴不做改动，调用方无需读取正文 */
export function pasteFixPlanFrom(settings: ImageTransferSettings): PasteFixPlan | null {
	const plan: PasteFixPlan = {
		transfer: settings.autoTransferImagesOnPaste !== false,
		typeset: settings.autoFixChatLogOnPaste === true,
		size: pastedImageSizeOptions(settings),
	};
	if (!plan.transfer && !plan.typeset && plan.size === null) return null;
	return plan;
}
