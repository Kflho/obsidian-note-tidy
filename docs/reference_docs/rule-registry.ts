/**
 * 规则登记表：**一条规则一条记录**，把「规范出处 ↔ 设置开关 ↔ 实现 ↔ 测试」串起来。
 *
 * ## 这张表的作用
 *
 * 排版规则是在笔记规范（vault 里的 `data/data note/data note.md`）里讨论出来的，
 * 代码这边靠注释里的"英文符号 1""标记命名 4"来标出处。讨论久了必然出事：
 * 规范改过一轮之后（`latex 符号格式` 这一节被并进 `通用符号` 并重新编号），
 * 注释里的出处就不一致了 —— 没人知道哪条实现对应哪条规则，也没人知道改规范要动哪里。
 *
 * 这张表把三件事固定下来，并由 test/rules.test.ts 逐条核对：
 * 1. **规范出处真的存在**（章节路径 + 条目号能在规范笔记里找到；找不到规范文件时自动跳过，CI 不受影响）；
 * 2. **开关真的存在**（`switchKeys` 里的每一项都必须是设置字段，且设置面板里有对应的项；反过来每个设置字段也都要有规则用着）；
 * 3. **实现与测试真的存在**（`impl.file` 里的符号、`tests` 里的文件都必须能找到）。
 *
 * 这样"规范改了、代码没跟上"会变成一条测试失败，而不是半年后的一次考古。
 *
 * ## 状态说明
 *
 * - `done`：有实现，行为与规范一致；
 * - `partial`：实现了，但有已知偏差（`note` 里写明差在哪）；
 * - `spec-only`：规范里有这一项，代码里没有对应实现（`note` 里写明现状）。
 *
 * `docs/reference_docs/规则登记表.md` 由本文件生成（`node test/run-tests.mjs --update-rules-doc`）。
 *
 * 只被测试与文档生成用到，不进 main.js —— 所以这里可以放心 import node 内置模块。
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** 规范出处：规范笔记里的章节路径 + 条目号 */
export interface SpecRef {
	/** 章节路径，用 ` / ` 连接各级标题，如 `格式 / 排版格式 / 标点符号 / 通用符号` */
	path: string;
	/** 该节里第几条（规范用 `1.` `2.` 编号，只处理顶格的那些） */
	item: number;
}

/** 实现状态 */
export type RuleStatus = 'done' | 'partial' | 'spec-only';

export interface RuleRecord {
	/** 稳定标识 */
	id: string;
	/** 一句话说明这条规则做什么 */
	name: string;
	/** 规范出处；规范里没有对应条目时为 null */
	spec: SpecRef | null;
	status: RuleStatus;
	/** 这条规则牵动的设置开关（设置字段名）；没有开关时是空数组 */
	switchKeys: string[];
	/** 实现位置：文件 + 其中的声明名（导出与否都行） */
	impl: { file: string; symbols: string[] };
	/** 覆盖这条规则的测试文件 */
	tests: string[];
	/** 备注：已知偏差、重复实现、规范缺口…（status 不是 done 时必填） */
	note?: string;
}

export interface RuleSection {
	heading: string;
	rules: RuleRecord[];
}

/**
 * 规范笔记的位置：环境变量优先，否则按下面的候选路径找第一份存在的。
 *
 * 源码仓库（projects/js_02）与 vault 不在同一棵树里 —— 从前那个相对路径
 * `../../../data/data note/data note.md` 是"仓库就在插件目录里"时代的写法，
 * 迁移后指到了 projects 下，核对会被静默跳过。第一条候选是本机 vault 的绝对路径
 * （2026-10 规范笔记跟着 vault 重组挪到了 `study/personal/data/`，旧路径留作备用）。
 */
export const SPEC_NOTE_PATH =
	process.env.NOTE_TIDY_SPEC ??
	['../../../data/data note/data note.md'].find(candidate => existsSync(resolve(candidate))) ??
	'';

/**
 * 规范里的章节路径。
 *
 * 2026-09 规范重排过两次：`## 排版格式` 这一层被取消（各节直接放在 `# 格式` 下）、
 * `标签` / `数字` 改名成 `标签格式` / `数字格式`、`## latex 排版格式` 并进了
 * `### 公式代码格式`、代码格式那一节重编了号；规范笔记也从 `note note.md`
 * 换成了 `data note.md`（`命名` / `格式` 两章现在都在这一篇里），
 * 原来 `命名 / 标记命名` 那一节整节删掉了（见 structure.markers 的备注）。
 * 这份路径跟着规范走 —— 规范再改，test/rules.test.ts 会立刻报"找不到这一节"。
 */
const S = {
	general: '格式 / 概论',
	code: '格式 / 代码格式',
	formulaCode: '格式 / 代码格式 / 公式代码格式',
	tag: '格式 / 标签格式',
	digit: '格式 / 数字格式',
	punctGeneral: '格式 / 标点符号 / 概论',
	symbolInteraction: '格式 / 标点符号 / 符号交互',
	commonSymbol: '格式 / 标点符号 / 通用符号',
	cnSymbol: '格式 / 标点符号 / 中文符号',
	enSymbol: '格式 / 标点符号 / 英文符号',
	mathSymbol: '格式 / 标点符号 / 数学符号',
	textGeneral: '格式 / 文字格式 / 概论',
	textChinese: '格式 / 文字格式 / 中文',
} as const;

export const RULE_SECTIONS: RuleSection[] = [
	{
		heading: '图片功能',
		rules: [
			{
				id: 'image.transfer',
				name: '外部路径与 data URI 图片导入仓库，链接换成内部双链',
				spec: null,
				status: 'done',
				switchKeys: ['attachmentLocation', 'customAttachmentFolder'],
				impl: {
					file: 'src/image/transfer.ts',
					symbols: ['transferExternalImages', 'transferImagesInText', 'htmlImagesToMarkdown', 'decodeDataImage', 'discardImportedFiles'],
				},
				tests: ['test/image-transfer.test.ts', 'test/paste-fix.test.ts'],
				note: '依赖 Obsidian 的 vault / fileManager API；附件夹定位另有 image.attachment-folder 一条。导入是"先复制文件、再写回链接"两步，中间隔着异步（导入外部图片 / 转码 / 排版）——**写回失败时要把刚导入的文件回滚掉**（`discardImportedFiles`）：链接没有写上、文件留在仓库里就不再被任何笔记引用（2026-09 用户库里的 40 张是这样留下的，见 `cross.range-indent`）。一次导入里每张图各自命名：会转格式的先问一句目标扩展名（`handOffExtension`），名字就按那个格式要空位；转码没成再换回原扩展名 —— 见 `image.unique-name` 与 `image.hand-off-converter`。**第二类输入是 base64 data URI**（`![说明](data:image/webp;base64,…)`）。在编辑器里复制图文再粘回 Obsidian 时，剪贴板里没有图片文件，Obsidian 的 HTML 转换只把 png / jpeg 的 data URI 存成附件，webp 等格式原样写进正文，链接目标就是几十 KB 的 base64（2026-12 用户报告为"图片被命名成超长文字"）。本函数按 MIME 解码、按同一套命名与转格式规则存盘，再把链接替换为 `![[新名字]]`；解码上限是 `MAX_DATA_IMAGE_BYTES`（32 MB），格式不在受管清单内的保持原样。**第三类输入是剪贴板纯文本里的 HTML `<img>` 标签**：QQ 复制聊天记录时图片写成 `<img src="file://D:\\…jpg" />`（`file://` 后直接跟盘符路径，路径可能带空格），`htmlImagesToMarkdown` 把它转成 `![](…)` 后交给 `transferImagesInText`；`ImageTasks.pasteAsChatLog`（右键「粘贴为聊天记录」）按「导入外部图片」开关执行这一步，再排版并套用默认尺寸，写入失败同样用 `discardImportedFiles` 回滚；开关关着时保留原标签。2027-01 用户报告：直接粘贴会转换图片，右键「粘贴为聊天记录」却直接显示文件链接',
			},
			{
				id: 'image.convert',
				name: '图片格式转换与优化：插件自带的 canvas 编码器（导入 / 粘贴 / 两条命令 /「整理图片」共用）',
				spec: null,
				status: 'done',
				switchKeys: ['convertImportedImages', 'vaultConvertFormat', 'convertQuality', 'tidyConvertFormat', 'pngquantPath', 'pngquantQuality'],
				impl: {
					file: 'src/image/convert.ts',
					symbols: [
						'convertImageBytes', 'convertVaultImage', 'optimizeVaultImage', 'convertPlanFrom', 'plannedExtension',
						'targetExtension', 'convertedFileName', 'shouldConvertFile', 'selectConvertibleImages',
						'selectPendingImages', 'SAME_FORMAT_MIN_SAVING', 'looksLikeFormat', 'formatLabel', 'encodeWithCanvas',
					],
				},
				tests: ['test/image-convert.test.ts', 'test/image-marker.test.ts', 'test/image-transfer.test.ts', 'test/image-tidy.test.ts', 'test/commands.test.ts'],
				note: '**不依赖任何别的插件**：解码 → 画到 canvas → `canvas.toBlob(mime, quality/100)`，这是浏览器自带的编码器（也是 Image Converter 转 webp/jpg/png 用的那一句）。以前这一层是借它的转码器（`imageProcessor.processImage` + 它的预设），2026-09 拆掉的理由有两条：① 它的转码器是**实例级状态**、经不起两次调用叠在一起，而它自己的粘贴处理又是并发执行的（`handlePaste` 里 `files.map(async …)`），一批图各算各的输出名、同一秒算出来的名字重复，后写的直接 `File already exists` 丢图（用户实测"粘两张只剩第一张"）；② 借它就得跟着它的预设走（目标格式、质量都在它那儿），它一关插件我们这边转格式就整条失效。四个入口共用同一个计划（`convertPlanFrom`：`vaultConvertFormat` + `convertQuality`，默认 webp / 75）：① **导入外部图片时同时转**（`convertImportedImages`，默认开）；② **粘贴进来的图片**（见 `image.paste-images`）；③ 命令 `convert-images-current-note` / `convert-images-entire-vault`（「把当前笔记 / 整个仓库的图片转换为指定格式」，当前笔记那条用来先在一篇上试）；④ **「整理图片」里的转换那一步**（`tidyConvertFormat`，默认开）—— 它在"合并重复副本"之后执行：马上要被合并掉的副本不必白转一趟。三条规则：① **`.gif` 与动画 WebP 不转换**（canvas 只绘制第一帧，动图会变成静图且无法恢复）；② **已按同一计划优化过的不再压缩**，计划指纹（格式 + 质量 / pngquant 质量档）写在图片元数据里（见 `image.optimize-mark`）：相同计划再次遇到同一张图时读到一致标记就跳过，粘贴进来本来就是 webp 的图片也会先按目标质量优化一次；③ **格式转换采用编码结果（即使比原来大）**，目标格式统一优先；**同格式重压只采用收益达到 10%（`SAME_FORMAT_MIN_SAVING`）的结果**，收益不足时保留原图像素、只写标记，避免旧图被反复有损压缩而逐代失真（2026-12 实测：WebP 质量 75 同质量重压每代只小 0.5%–1%，pngquant 二次压缩只小 6.6%，质量 95 的 WebP 压到 75 省 36%）。候选筛选先按扩展名（`shouldConvertFile`：同格式 WebP / JPEG 与 PNGQUANT 也进入候选），再由 `selectPendingImages` 读取同格式与 PNG 候选的字节、排除已优化和动画 WebP；执行阶段用 `optimizeVaultImage` 返回 `kept`，区分实际转换与只写标记。另外三条工程上的取舍：**先转换、再写入磁盘**（不产生谁也指不到的中间 png，也不需要删除步骤）；**名字按最终扩展名生成**（`plannedExtension` 先问一句"这张图最终是什么格式"，命名只处理"文件最终会有的名字"，重名时它自己往后推一秒 —— 按源扩展名生成会让同一秒里的 png 与 jpg 各占一个名字，而两张最终都叫 `xxx.webp`，见 `image.unique-name`）；**解不开的格式按原样留着**（HEIC / TIFF 这类 Chromium 原生不支持的，`decodeImage` 两条路都试过才放弃，图片一个字节都不会丢）。它比我们多的能力（AVIF 走 ffmpeg、pngquant、非破坏性缩放）我们不做：要做那些的用户继续用 Image Converter 自己，两边互不干涉',
			},
			{
				id: 'image.optimize-mark',
				name: '图片优化标记：把优化计划写进 PNG / JPEG / WebP 元数据，相同计划跳过',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/optimize-mark.ts',
					symbols: ['optimizationStamp', 'isOptimizedFor', 'readOptimizationMarker', 'writeOptimizationMarker', 'isAnimatedWebp'],
				},
				tests: ['test/image-marker.test.ts', 'test/image-convert.test.ts', 'test/pngquant.test.ts', 'test/image-transfer.test.ts'],
				note: '**用途**：扩展名只能区分"是不是目标格式"，无法区分"这张同格式图片是否已优化过"。目标格式为 WebP 时，本来就是 webp 的粘贴图片会被跳过；目标格式为 PNG（pngquant）时扩展名始终是 `.png`，每次整理都会重新量化同一张图并逐代失真（2026-12 用户报告的重复压缩风险）。**写法**：计划指纹 `note-tidy:v1:{格式}:{质量}`（PNGQUANT 用质量档 `65-80`）写入容器元数据——PNG 的 `tEXt` 块（关键字 `NoteTidy`，放在 `IEND` 之前）、JPEG 的 `COM` 段（`SOI` 之后）、WebP 的 RIFF `NTID` 块（末尾，同时更新 RIFF 大小字段）；同名同计划读到一致标记即跳过，格式或质量设置变化后重新处理；容器解析失败返回 `null`，调用方保留原字节。**动画 WebP**：`ANIM` / `ANMF` 块或 `VP8X` 动画标志位任一命中即视为动图，编码前排除（`isAnimatedWebp`）。2026-12 用 Pillow 生成的真实 PNG / JPEG / WebP（含透明通道与动画 WebP）验证：写入标记后像素、模式、尺寸与动画帧数不变',
			},
			{
				id: 'image.paste-images',
				name: '粘贴图片：由本插件接管（一张一张存盘 + 转格式 + 写链接）',
				spec: null,
				status: 'done',
				switchKeys: ['takeOverImagePaste'],
				impl: {
					file: 'src/ui/paste-images.ts',
					symbols: ['imageFilesFromClipboard', 'pastedImageName', 'buildPasteText', 'isImageFile'],
				},
				tests: ['test/paste-images.test.ts', 'test/paste-watch.test.ts', 'test/paste-fix.test.ts'],
				note: '编辑器里粘贴**图片文件**时，`editor-paste` 里先看剪贴板有没有图片（`imageFilesFromClipboard`：`items` 里 `kind === "file"` 且识别得出是图片的；没有 `items` 才退回 `files`，两条路不合并否则会存两遍）。有就 `preventDefault` 自己接管，一次粘贴一批图全归我们：**一张一张**存进附件夹（`ImageTasks.pasteImages` → `savePastedImages` → `importImageBytes`，名字按 `image.unique-name` 那套不重名的规矩生成、格式按 `image.convert` 处理），再把剪贴板的文字与 `![[链接]]` 写进正文（`buildPasteText`：**文字在前、图片在后**，各占一行 —— `text/plain` 里没有图片占位符，相对位置给不出来；粘贴进 GFM 表格单元格时行间改用 `<br>`、文字里的换行也改 `<br>`，单元格里的原始换行会把表格行切断、后面的图落到表格外），最后与其他插件的粘贴用同一套判据修一遍：文字像聊天记录就执行 `fixPastedRange`（同时套用默认尺寸，一次写回），不像就只套用默认尺寸（`image.paste-size`）。**接管的原因**：这件事以前交给 Image Converter 的自动粘贴，但它那边是**并发**执行的（`handlePaste` / `handleDrop` 里都是 `files.map(async …)`）：一批图各算各的输出名，同一秒算出来的名字重复，后写的那个直接 `File already exists` 丢图（2026-09 用户实测"粘两张只剩第一张"）；它既没有开关、也不看 `defaultPrevented`，所以我们只能让它别再管 —— **它的「Never process filenames」设为 `*`**（那一项只作用于它的自动粘贴 / 拖放，右键 Process image 与批量功能都还在），设置面板里这一项的说明里写着。两个前提缺一不可：这次粘贴**没人管**（`evt.defaultPrevented` 为真说明别的插件已经在存这些图了，我们不重复处理 —— 尺寸这一项照样执行，见 `image.paste-size`）、开关 `takeOverImagePaste` 开着。关掉开关就回到其他插件的粘贴那套流程（观察者 + 文本修复 + 尺寸等待表）',
			},
			{
				id: 'image.pngquant',
				name: 'PNG（pngquant）：把 PNG 交给系统里装的 pngquant 压（有损调色板量化）',
				spec: null,
				status: 'done',
				switchKeys: ['pngquantPath', 'pngquantQuality'],
				impl: {
					file: 'src/image/pngquant.ts',
					symbols: [
						'runPngquant', 'probePngquant', 'setPngquantProbe', 'pngquantCandidates',
						'resolvePngquantExecutable', 'PNGQUANT_COMMAND', 'DEFAULT_PNGQUANT_QUALITY',
					],
				},
				tests: ['test/pngquant.test.ts', 'test/image-convert.test.ts'],
				note: '**只调系统里装的那份，不捆绑、不下载**：pngquant 是 GPL / 商业双许可的外部可执行文件（[pngquant.org](https://pngquant.org/)），打进 0-BSD 的社区插件里既改变整个分发包的许可、又要多背 1 MB 的 base64（市场安装只拉 main.js / manifest / styles 三个文件，二进制只能编进 main.js）。**用户装，插件负责找到它**：设置里填了就用填的那个（完整路径或命令名都行），**留空＝先在 `PATH` 里找 `pngquant`，再退到几个常见安装位置**（`pngquantCandidates`：Windows 的 `%LOCALAPPDATA%\\Programs\\pngquant`、choco、scoop、winget 链接目录；macOS 的 brew 两处；Linux 的 `/usr/bin` 等 —— 只列**真实存在**的那些，免得白起进程）。这一条是刻意比 Image Converter 多做的：它只处理设置里那个完整路径，连 `PATH` 都不找，所以"装好了但没配路径"在那边等于没装。动手之前**先探一次**（`probePngquant`，执行 `<候选> --version`，5 秒超时，探测结果记在模块里供 `runPngquant` 复用）：两条转换命令与「整理图片」探不到就**整步不做并提示去装 / 去填路径**（不让几十张图一张张"跳过"完再报个含糊数字），导入与粘贴那两条路探不到就按原格式入库（不打断用户正在干的事）。调用方式照抄 Image Converter（实测它的实现）：`pngquant --quality <min-max> -`，PNG 从 stdin 进、压缩后的 PNG 从 stdout 出；质量档是 `min-max` 字符串（默认 `65-80`）而不是我们那套 0–100 单值。**退出码非 0 一律按原图处理**：质量够不到 min 时 pngquant 会原样吐 24-bit PNG 并 `exit 99`（官方文档明说），那正是"压不动"的信号，我们按原图留着 —— 与 Image Converter 的 `code !== 0 → 抛错 → 原图` 同一个结果。四条边界：① **只接 PNG 源**（它只支持 PNG，喂 jpg 进去只会报错退出，`shouldConvertFile` 里挡掉），并且不套"已是目标格式就不转"——压 PNG 正是它的活；② 输出仍是 `.png`，所以库里已有的图**名字不变**，`optimizeVaultImage` 会跳过改名那一步、直接写回内容；③ **同格式压缩也按 10% 收益门槛取舍并写标记**：已按当前质量档压过的 PNG 直接跳过（`isOptimizedFor`），二次压缩收益不足 10% 时保留原图像素、只写标记（2026-12 实测同一张 PNG 二次 pngquant 只小 6.6%，按旧逻辑反复压会逐代失真）；④ 找不到可执行文件时**同一句提示只记录一次**（一批几十张图共用，控制台只出一条）',
			},
			{
				id: 'image.attachment-folder',
				name: '附件文件夹定位与按需创建',
				spec: null,
				status: 'done',
				switchKeys: ['attachmentLocation', 'customAttachmentFolder'],
				impl: {
					file: 'src/image/attachment-folder.ts',
					symbols: ['resolveAttachmentFolder', 'getTargetAttachmentFolder', 'ensureFolder', 'parentPathOf'],
				},
				tests: [],
				note: '「只算路径」与「真的要写才创建」分成两步，避免给没有图片的笔记凭空建空文件夹',
			},
			{
				id: 'image.garbled',
				name: '乱码图片改名（特殊字符 / URL 编码残留 / 纯数字点号）',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/image/rename.ts', symbols: ['isGarbledImageName', 'renameGarbledImages'] },
				tests: [],
				note: '三条判据见 isGarbledImageName 的注释；改名走 Obsidian 原生 renameFile，所以没有纯函数单测',
			},
			{
				id: 'image.rename-preset',
				name: '按预设改名（含强制模式与「已符合格式就保留原名」）',
				spec: null,
				status: 'done',
				switchKeys: ['imageNamePreset'],
				impl: {
					file: 'src/image/rename.ts',
					symbols: ['renameImagesToPreset', 'countImages'],
				},
				tests: [],
				note: '预设 → 正则的转换在 image/naming.ts 的 matchesNamePreset',
			},
			{
				id: 'image.unique-name',
				name: '文件名在仓库里唯一（五层检查，重名往后推一秒）',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/naming.ts',
					symbols: ['generateUniqueTargetPath', 'buildVaultBasenameMap'],
				},
				tests: ['test/image-transfer.test.ts', 'test/image-naming.test.ts'],
				note: '裸文件名链接一旦重名，笔记可能显示成另一张图，这条规则是图片功能的硬约束。五层检查全在 `generateUniqueTargetPath` 里（目标路径 → 批次预留路径 → 批次预留 basename → 调用方传入的全库 basename 表 → 这次运行已经发出的名字），重名时把时间戳往后推一秒重试 —— 批量重命名里"同一秒处理一批图也各得一个名字"靠的就是它。**调用方传的扩展名必须是文件最终会有的那个**：批量重命名传它自己的扩展名；导入交接转格式时传目标格式（先用 `handOffExtension` 问一句，转码没成再换回原扩展名要个空位）。按源扩展名传会让同一秒里的 png 与 jpg 各占一个名字，而两张最终都叫 `xxx.webp`，第二张重名即放弃转换（2026-09 用户报告的"粘贴多张图只有第一张转了 webp"，回归测试在 test/image-transfer.test.ts 第 3 节）。**第五层是 2026-11 补的**：粘贴图片与整理选中内容这两条调用路径每次都新建空的预留表，表里既没有仓库已有的名字，也不跨批次保留；同一秒写进不同文件夹的两张图各自通过检查，结果同名不同内容（用户库里出现 615 组）。现在按仓库记录这次运行已经发出的名字，仓库文件数量变化时补登记现有文件名，调用方传入空表也拦得住；回归测试 test/image-naming.test.ts',
			},
			{
				id: 'image.same-name',
				name: '同名图片歧义时不猜（宁可跳过，也不改错文件）',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/links.ts',
					symbols: ['resolveImageLink', 'buildBasenameIndex', 'linkBasename'],
				},
				tests: ['test/image-organizer.test.ts'],
			},
			{
				id: 'image.link-format',
				name: '链接写法：完整路径还是仅文件名（同名时强制完整路径）',
				spec: null,
				status: 'done',
				switchKeys: ['renameLinkFormat'],
				impl: {
					file: 'src/image/links.ts',
					symbols: ['chooseLinkTarget', 'isImagePath', 'buildCopyName'],
				},
				tests: ['test/image-organizer.test.ts'],
			},
			{
				id: 'image.link-normalize',
				name: '改名后统一修正全库链接格式（保留 `#片段`）',
				spec: null,
				status: 'done',
				switchKeys: ['renameLinkFormat'],
				impl: { file: 'src/image/rename.ts', symbols: ['fixImageLinkFormats'] },
				tests: [],
			},
			{
				id: 'image.organize',
				name: '整理图片位置：把图片收进本笔记的附件夹（没别人用就搬、还有别人用才复制）',
				spec: null,
				status: 'done',
				switchKeys: ['attachmentLocation', 'customAttachmentFolder', 'renameLinkFormat'],
				impl: { file: 'src/image/organize.ts', symbols: ['organizeNoteImages'] },
				tests: ['test/image-organizer.test.ts'],
				note: '三个入口，同一个任务 `ImageTasks.organizeImages`：两条命令（`organize-images-current-note`「整理当前笔记的图片位置」/ `organize-images-entire-vault`「整理整个仓库的图片位置」）与文件 / 笔记右键「图片功能」里的「整理图片位置」。逐条 `![[…]]` 链接四档处理：① 图片已经在笔记自己的附件夹里、链接写的就是它 → 一个字都不动；② 附件夹里已有**逐字节相同**的副本 → 只把链接指过去（`relinked`，不重复复制）；③ 这张图**别的笔记还在用** → 复制一份进附件夹（`copied`，源文件留在原处）；④ **只有本笔记引用它** → 直接移入附件夹（`moved`，源文件不在原地留副本）。目标夹由 `resolveAttachmentFolder` 算（系统设置 `attachmentFolderPath` 为 `./attachments` 时 = 笔记所在文件夹 + `attachments`，跟着笔记走）；链接写成文件名还是完整路径由 `chooseLinkTarget` 决定（同名时强制完整路径，见 `image.link-format`）。**③ / ④ 分**的做法：`tasks.ts` 的 `countDocumentUsages` 把全库 md / canvas 读一遍、按**文档**去重统计"每个文件名被几篇文档引用"（注意与 `image.tidy` 那份"引用次数"口径不同：那边数次数、决定同目录查重留哪张），减去本笔记自己这一篇，还有别人引用才算"共享"。**保守的三处**：不传统计函数（老调用方）一律按"别人还在用"只复制；统计表**第一次真要搬图时才扫**（没有可搬的图就一页笔记都不多读）；有文档读不出来时整趟退回"只复制"，并在结果提示里说明 —— 把别人还在用的图搬走会让那篇笔记断图，而多留一份副本只是浪费空间，两边代价不对等。**2026-10 补第 ④ 档的由来**：此前一律复制，用户执行完「整理图片位置」发现旧附件夹还留着整套 160 张重复图（"图片怎么还在老文件夹里"），而「清理没人引用的附件」（`image.unused`）是按**文件名**判定引用的 —— 同名副本被判成"有人用"，永远清不掉，于是旧文件夹里一直留着没有任何笔记引用的图片（那次还叠加了"整理时笔记在老附件夹里、整理完又把笔记挪去别处"，副本位于兄弟目录）。搬走走 Obsidian 原生 `fileManager.renameFile`（时间戳保留；万一还有我们没扫到的引用，Obsidian 会自己更新链接），索引里用 `reseatInBasenameIndex` 把旧名字下的登记移除再登记到新名字（否则裸文件名链接可能指到一个名字已经不对的文件）。同一张图被这篇笔记引用两次时，第二处链接读到的还是老路径（笔记文本是一开头读进来的快照），靠 `movedAliases` 别名表（旧链接写法 / 旧路径 → 移到的那个文件）改写对。表格里 `![[图.png\\|100]]` 那种转义竖线照样处理、原样写回（见 `image.table-escape`）',
			},
			{
				id: 'image.tidy',
				name: '整理图片：转换图片格式 + 合并内容相同的重复副本 + 清理没人引用的附件（命令 / 右键菜单 / 左侧栏图标）',
				spec: null,
				status: 'done',
				switchKeys: ['tidyConvertFormat', 'autoClearUnusedImages', 'tidyImagesRibbonIcon'],
				impl: {
					file: 'src/image/dedupe.ts',
					symbols: [
						'groupByFolderAndSize', 'findIdenticalGroups', 'chooseKeeper',
						'rewriteImageReferences', 'countImageReferences', 'collectImageTargets',
						'isManagedImageExtension', 'sameBytes',
					],
				},
				tests: ['test/image-dedupe.test.ts', 'test/image-tidy.test.ts', 'test/commands.test.ts'],
				note: '三个入口，同一个任务 `ImageTasks.tidyImages`：① 命令 `tidy-images`（「整理图片（转换格式 + 合并重复副本 + 清理没人引用的附件）」，名字在 `ui/image-menu.ts` 的 `TIDY_IMAGES_LABEL` 里只写一份）—— 先弹确认框；② 文件 / 文件夹右键的「图片功能」二级栏（2026-09 补齐：它不吃右键点的是哪个文件，合并与转换都是全库范围，所以两条路给的是同一件事，同样先弹确认框）；③ **左侧栏图标**（`tidyImagesRibbonIcon`，默认开）—— **一键整理**、不弹确认框（图标沿用 `image-file`，与 Clear Unused Images 那个按钮一样，方便用户直接换掉它）。四步固定顺序：**① 改写引用 → ② 删掉多余的副本 → ③ 转换格式 → ④ **清理没人引用的图片**（`image.unused`，自己实现，不调别家命令）**。①② 不能反（反了会留下断链）；**③ 排在合并之后**是 2026-09 并入格式转换时定的：马上要被合并掉的副本不必白转一趟（待转清单先按路径排掉 `dropFiles`，否则对已经进回收站的文件读盘只会得到一次"失败"，把结果里的数字弄脏），改名仍使用 Obsidian 原生 `fileManager.renameFile`，链接自动更新；④ 排最后，前面两步刚把多余的副本删掉，这时清一遍最干净。**只合并同一文件夹里的**：同目录的孪生文件是"同一张图粘了两次"（时间戳差几秒），纯浪费；跨目录的同图是 `image.organize` 特意给每篇笔记拷的副本（笔记走到哪儿都自带图片），删了反而破坏设计。判定"内容相同"分两步：先按 **目录 + 字节数** 粗分组（不读盘），再在组内**逐字节比对** —— 不用哈希（省掉 crypto 依赖，也没有"碰撞把两张不同的图判成一张"的理论风险）。留哪张看**引用次数**（一样多取名字最小的，保证结果可复现）；改写覆盖 `![[名]]`（含 `|尺寸`）、`[[名]]`、`![](.../名)` 与 canvas 的 `"file"`，按名字替换并用 `(?<![\\w.-])…(?![\\w.])` 卡住词边界（挡住长名字的一部分）。副本使用 `fileManager.trashFile`（用户设置的删除方式）。转换那一步的规矩见 `image.convert`（动图与动画 WebP 不转、已按同一计划优化过的不再压、格式转换采用编码结果、同格式重压按 10% 收益门槛取舍），开关是 `tidyConvertFormat`（默认开），目标格式读不出来时**整步跳过**并把原因写进结果提示（`readConversion` 只读不弹通知 —— 批量期间的通知会被 `NoticeSuppressor` 挡掉）。最后若 `autoClearUnusedImages` 打开，就调我们自己的 `clearUnusedImages` 清一遍"没人引用的图片"（判定与保守之处见 `image.unused`；单张删不掉只记日志，不影响合并结果）。结果提示按**实际发生了什么**拼（合并 / 转换 / 清理各一句），什么都没做时说"没有需要整理的图片"',
			},
			{
				id: 'image.unused',
				name: '清理没人引用的图片附件（整理图片的第④步 + 独立命令）',
				spec: null,
				status: 'done',
				switchKeys: ['autoClearUnusedImages'],
				impl: {
					file: 'src/image/unused.ts',
					symbols: ['selectUnusedImages', 'collectImageReferences', 'isImageFileName'],
				},
				tests: ['test/image-unused.test.ts', 'test/image-tidy.test.ts', 'test/commands.test.ts'],
				note: '**自己实现，不依赖 Clear Unused Images**（`oz-clear-unused-images`）。判定分两种引用：**只写文件名**（`![[图.png]]`）时同名文件全部算"有人用"—— 链接指向哪一张由 Obsidian 现算，本模块不猜；**带路径**（`![[附件/图.png]]`、`![](../附件/图.png)`）时交给解析器（`tasks.ts` 传入 `resolveImageLink`，与改名、整理图片位置同一套）算成具体文件，**只保护那一个文件**。路径解析不出来（写错了、文件不在了）退回按文件名保护。2026-11 用户报"这张图没人引用却没清掉"，原因是一律按文件名比较：别的文件夹里有一个同名图被引用，这张没人用的也跟着免于清理。识别的写法：`![[图.png]]`、`[[图.png]]`、`![](路径/图.png)`、canvas 的 `"file": "路径/图.png"`；带 `#片段` 与 `|尺寸` 也支持，表格里写成 `![[图.png\|100]]` 的也算（2026-09 的误删事故就是漏了这一种，见 `image.table-escape`）；文件名不区分大小写。三条刻意的保守：① **只清图片**（png/jpg/gif/bmp/webp/heic/avif/svg，见 `isImageFileName`）—— pdf、音频、其它附件一个都不碰，它们的引用写法五花八门，误判的代价比"少清几个"大得多；② **只处理笔记与 canvas 里的引用**（`.md` / `.canvas` 之外的文件一概不看，这也是 Clear Unused Images 的口径）；③ 删除使用 `fileManager.trashFile`（用户设的回收站），误删了可以恢复。**有一个文档读不出来就整步不做**（`clearUnusedImages` 直接返回 0）—— 读不到就不能断言"没人引用"，宁可这一次不清。两个入口：① 「整理图片」的第 ④ 步（`autoClearUnusedImages`，默认开，排在最后 —— 前面刚把多余的副本删掉，这时清一遍最干净）；② 命令 `clear-unused-images`（「清理没人引用的图片」，先弹确认框，与第 ④ 步同一个实现）',
			},
			{
				id: 'image.size',
				name: '图片大小批改（宽 / 高 / 是否覆盖已有尺寸）',
				spec: null,
				status: 'done',
				switchKeys: ['imageSizeWidth', 'imageSizeHeight', 'imageSizeOverwrite'],
				impl: {
					file: 'src/image/size.ts',
					symbols: ['applyImageSize', 'validateImageSize', 'toSizeString'],
				},
				tests: ['test/image-size.test.ts'],
			},
			{
				id: 'image.paste-size',
				name: '粘贴进来的图片自动套用默认尺寸（与「快速设置图片大小」同一套参数）',
				spec: null,
				status: 'done',
				switchKeys: ['autoSetImageSizeOnPaste', 'imageSizeWidth', 'imageSizeHeight', 'imageSizeOverwrite'],
				impl: {
					file: 'src/image/size.ts',
					symbols: ['applyImageSize', 'pastedImageSizeOptions', 'validateImageSize', 'toSizeString'],
				},
				tests: ['test/image-size.test.ts', 'test/paste-watch.test.ts', 'test/context-indent.test.ts', 'test/paste-fix.test.ts'],
				note: '粘贴的内容多半是聊天截图，尺寸该与笔记里其它图一致 —— 2026-09 用户要的"开启后粘贴的图片自动变成预设大小"。范围与文本修复**完全同一套**（`[粘贴起点, 光标处)`，见 `cross.auto-fix-paste`），只改粘贴范围、不写盘、撤销一次回退；三种粘贴都算：Obsidian 自己存下的截图、Image Converter 转完插进来的图、粘贴文本里带的图片链接（`![[图.png]]` 与 `![](图.png)` 都支持，后者尺寸写在 alt 槽位）。**与文本修复共用一次写回**：粘贴范围像聊天记录时由 `ImageTasks.fixPastedRange` 内部同时套用默认尺寸（`typesetEditorRange` 的 `sizeOptions` 参数），不像时由 `ImageTasks.sizePastedRange` 单独处理 —— 两处都在 `text/pipeline` 之后再改链接，尺寸只改别名，与排版互不干扰；「排版选中内容」**不改图片尺寸**（手动改尺寸有专门的命令与菜单项，见 `image.size`）。与文本修复相比有两处不同：① **其他插件接管这次粘贴时也照样处理**（Image Converter 处理图片文件时会 `preventDefault`，但图片是它存进仓库、链接是它插进正文的 —— 这些图片同样需要套用默认尺寸；文本修复不参与）；② **粘贴后要持续观察一段时间**：一次粘贴可能分几次写入编辑器（粘贴多张图时逐张存盘 / 转码，每存好一张才插一条链接），所以用 `PasteSizeWatcher` 等待 5 秒（每次变化重新计时）+ 总时长上限 20 秒，每变一次就再检查一次 —— 幂等（已有尺寸的不再动）所以重复执行没有副作用，`sizePastedRange` 还会先检查粘贴范围里有没有 `![`，再决定是否扫描正则。有三种情况不改动，都收在 `pastedImageSizeOptions` 里：开关关着、**宽度留空**（那一档在 `image.size` 里是"移除已有尺寸"，粘贴时自动删尺寸不是这个功能该干的事）、尺寸填错（与「快速设置图片大小」共用 `validateImageSize`）',
			},
			{
				id: 'image.local-api',
				name: '本机导入接口：127.0.0.1 上的批量导入与整理入口（默认关闭，token 认证）',
				spec: null,
				status: 'done',
				switchKeys: ['localApiEnabled'],
				impl: {
					file: 'src/api/local-api-server.ts',
					symbols: ['LocalApiServer', 'LOCAL_API_HOST', 'DEFAULT_LOCAL_API_PORT'],
				},
				tests: ['test/local-api.test.ts', 'test/settings.test.ts'],
				note: '默认关闭（设置「图片 → 本机导入接口」的 `localApiEnabled`）。开启后启动只监听 `127.0.0.1` 的本地 HTTP 服务（优先端口 17321，被占用时改用系统分配的端口），把 `{ enabled, port, token }` 写进 `data.json` 的 `localApi` 字段；关闭时写 `enabled: false` 并保留上次的端口与 token（字段由 `main.ts` 的 `loadSettings` / `saveSettings` 读写，不是设置面板字段）。路由：`GET /health` 无需 token，返回 `{ ok, ready, targetFormat, port }`（`targetFormat` 由 `resolveConvertPlan` 规范化成小写）；`POST /import` 需要 token（`Authorization: Bearer <token>` 或 `X-Note-Tidy-Token`），请求 `{ paths: 本机绝对路径数组, note?: 仓库内笔记路径 }`，逐张 `fs.readFile` 后走 `image/transfer.ts` 的 `importLocalPaths` → `importImageBytes`——与粘贴图片同一条命名 / 转格式 / 优化标记 / 全库重名检查管线，目标格式与质量按当前设置，返回 `results: [{ source, attachment, link, action }]`（单张失败 `action: "failed"` 带 `error`，其余照常导入）；带 `note` 时把笔记里的源路径几种写法（原样、正斜杠、`file://` 前缀）与旧附件链接（`![[旧名]]`、`![[旧名|…]]`、`![…](…/旧名)`；同一批里旧名出现多次时不换旧链接，避免同名误伤）替换成最终 `![[新名|默认尺寸]]`（尺寸取 `imageSizeWidth` / `imageSizeHeight`，宽度留空或非法时不带尺寸，见 `defaultImageLink`），返回 `note: { path, updated, replaced }`；`POST /tidy-images` 等价于「整理图片」命令（不弹确认框，批量任务被占用时返回 409）。HTTP 服务按到达顺序串行执行导入 / 整理；不返回 CORS 头（浏览器页面不能跨域调用，本机脚本直接请求不受影响）；请求体上限 2 MB、一次最多 2000 个路径。实现拆在四块：`api/local-api.ts` 类型与校验（`isAuthorized`、`parseLocalImportRequest`、`normalizeLocalApiInfo`）、`api/local-api-server.ts` HTTP 与队列、`image/local-import.ts` 笔记替换纯函数、`image/transfer.ts` 的 `importLocalPaths` 批量读取与 `importImageBytes` 复用',
			},
			{
				id: 'image.external-path',
				name: '弹性路径解析：URL 编码、Markdown 转义、大小写不一致都能找到文件',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/external-path.ts',
					symbols: ['flexibleProbing', 'resolvePhysicalPath'],
				},
				tests: [],
				note: '直接读磁盘，测试需要真实文件系统，故只有手动验证',
			},
			{
				id: 'image.extension-sets',
				name: '两套扩展名表：受管位图（会改名）与图片链接判定（更宽）',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/constants.ts',
					symbols: ['MANAGED_IMAGE_EXTENSIONS', 'MANAGED_IMAGE_EXT_RE', 'wikiEmbedRe', 'externalImageRe'],
				},
				tests: [],
				note: '刻意不合并：合并会让改名功能开始碰 .svg，或让 avif 链接解析不出来（见文件头注释）',
			},
			{
				id: 'image.table-escape',
				name: '表格里的图片链接：`![[图.png\\|100]]` 的转义竖线要还原',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/constants.ts',
					symbols: ['unescapeTableTarget'],
				},
				tests: ['test/image-unused.test.ts', 'test/image-dedupe.test.ts', 'test/image-scan.test.ts', 'test/image-size.test.ts', 'test/image-organizer.test.ts', 'test/paste-fix.test.ts'],
				note: '**2026-09 误删事故的根因**：GFM 表格里 `|` 必须写成 `\\|`，而所有链接正则都在 `|` 前面停下 —— `![[图.png\\|100]]` 捕获到的目标末尾会多一个转义反斜杠，`\\.(png|webp)$` 就匹配不上。于是 `collectImageTargets` 认为这张图没人引用，**清理没人引用的图片把表格里的图全删了**（用户报告的"表格里的图片链接不会被识别"）。修法是"读的时候还原"：`constants.ts` 的 `unescapeTableTarget` 把 `\\|` 还原成 `|`、去掉末尾那串反斜杠，`dedupe`（清理 / 合并的引用判定）、`scan`（状态栏计数与复制图片）、`links`（解析成文件）、`rename`（乱码改名 / 全量改名）、`organize`（搬运图片）、`size`（改图片尺寸）六处拿到 `match[1]` 之后都过一道。**写的时候反过来**：表格行里新加的别名竖线要补上 `\\`（`size.ts` 用 `line-scan` 的 `markTableLines` 识别表格行），已有的转义要原样写回去（`rename` 的链接格式归一、`organize` 的改写）—— 漏了它，竖线会把单元格切断。**2027-01 补粘贴一路**：粘贴范围只有单元格里的一段时（`typesetEditorRange` / `sizePastedRange`），`applyImageSize` 单看片段没有表格分隔行、认不出表格，补上的竖线没有转义，图片链接被切断（用户报告"粘贴图片到表格中图片无法显示或无法正确缩放大小"）；修法是 `applyImageSize` 增加可选的第三参数 `ImageSizeContext`（`inTableRow`），调用方按整篇文档用 `line-scan` 的 `isTableLineAt(document, offset)` 判定粘贴起点所在行后传入，第一行里的尺寸竖线一律写 `\\|`（`inTableRow` 只作用于第一行：换行会结束原来的表格行，换行后的链接不补转义）',
			},
			{
				id: 'image.selection-count',
				name: '状态栏显示当前选中内容里的图片张数',
				spec: null,
				status: 'done',
				switchKeys: ['showSelectionImageCount'],
				impl: {
					file: 'src/ui/selection-count.ts',
					symbols: ['formatSelectionImageCount', 'SelectionImageCount'],
				},
				tests: ['test/selection-count.test.ts'],
				note: '不是排版规则，是状态栏那一格的显示。"什么算一张图片"在 image.link-scan 那一条（与本条共用同一份扫描）；选区变化靠 CodeMirror 扩展（src/ui/selection-status.ts）：Obsidian 公开事件里只有 editor-change，拖选不触。数字是**按文件去重后的张数**：同一张图在选区里出现两次只算一张，与菜单标题、复制结果一致',
			},
			{
				id: 'image.link-scan',
				name: '图片嵌入扫描：`![[图.png]]` 与 `![说明](图.png)`，代码块与行内代码里的不算',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/scan.ts',
					symbols: ['collectImageRefs', 'countImageRefs', 'countDistinctImageRefs', 'distinctImageRefs', 'findImageRefAt', 'pickImageRefs'],
				},
				tests: ['test/image-scan.test.ts'],
				note: '状态栏计数与"复制图片"共用这一份扫描（前者要张数，后者要目标与位置）。只数嵌入，普通链接不算；"算不算图片"沿用 image/links 的 isImagePath；表格里的 `![[图.png\\|100]]` 也算（转义还原见 `image.table-escape`）。围栏代码块走 text/line-scan 的 markFenceLines —— 拿到的是片段，开头的 `---` 多半是分隔线，不能按 frontmatter 。**张数按文件去重**（`countDistinctImageRefs` / `distinctImageRefs`）：文件名在全库唯一（见 image.unique-name），所以 `![[附件/图.png]]` 与 `![[图.png]]` 算同一张，同一张图嵌两次只算一张 —— 状态栏、菜单标题与复制结果报告的是同一个数（2026-11 用户报这三处不一致）',
			},
			{
				id: 'image.copy-resolve',
				name: '复制图片：把引用解析成磁盘文件（同名不猜 + 去重）',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/copy.ts',
					symbols: ['resolveImageFiles', 'resolveImagePlan', 'describeCopyResult', 'absolutePathOf', 'basePathOf', 'isExternalTarget', 'baseNameOf', 'vaultPathFromResourceUrl'],
				},
				tests: ['test/image-copy.test.ts'],
				note: '解析规则沿用图片功能的老两条：同名歧义宁可跳过（links.ts 的 resolveImageLink）、同一张图只放一份（否则粘到文件夹里会多出「图 2.png」）。外部绝对路径（`D:\\图.png`）交给 external-path 去磁盘上找；`/开头` 是"仓库根目录"而不是磁盘根，不当外部路径处理。阅读模式里只有 `<img>`，拿 `internal-embed` 的 src，拿不到就把 `app://local/…` 的资源 URL 按适配器 basePath 还原成仓库路。**解析结果分两项**：能复制的文件（按路径去重）与找不到文件的引用数（`resolveImagePlan`）—— 复制完成后的提示报实际进剪贴板的张数，找不到文件时补一句"另有 N 处引用的图片文件没有找到"，数字与选中数量不一致时用户能看出原因（2026-11 用户报"选中的张数与复制的不一样"）',
			},
			{
				id: 'image.copy-to-clipboard',
				name: '复制图片到系统剪贴板：文件夹里能粘出文件，聊天窗口里能贴出图片',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/clipboard.ts',
					symbols: ['copyImageFiles', 'prewarmClipboard', 'scheduleClipboardPrewarm', 'clipboardCommandFor', 'clipboardWorkerScript', 'buildClipboardPayload', 'buildAppleScript', 'RichClipboardContent'],
				},
				tests: ['test/image-clipboard.test.ts'],
				note: 'Electron / 网页剪贴板只能写位图（CF_DIB），资源管理器不支持（Image Toolkit 的复制图片就是这个问题，粘进文件夹什么都没有），所以写**文件拖放列表**（CF_HDROP）得请系统工具代劳：Windows 用 powershell.exe（纯图片使用 WinForms 的 `DataObject`，图文混排使用 Win32 原生接口，见 `clipboardWorkerScript` 里的 C# 段），macOS 用 osascript 的 POSIX file。**纯图片那种方式不写文本格式**：CF_UNICODETEXT 与 CF_HDROP 同时存在时有些程序会粘两遍（Windows Terminal 修过这个 bug）。**图文混排这条处理路径反过来**：只写 HTML + 纯文本，**不放文件列表也不放位图**（有文件 QQ 就只贴图片、有位图微信就不解析 HTML），见 `image.copy-rich`。⚠️**脚本内容必须一个字节都不变**（2026-11 用户报"复制图片又卡十几秒"的根因）：Windows Defender 把"脚本里写剪贴板"当可疑行为，**每一份没见过的脚本内容**都要送云端判一次，判不出就等满 10 秒；判过的内容 0.28 秒（本机实测：同一份内容第 2 次起 0.28 秒、换路径字节相同照样 0.28 秒、把 `SetDataObject` 那行删掉第一次就 0.28 秒，可见触发点是剪贴板调用而不是 `-File`/命令行）。所以用户内容一律不进脚本：脚本恒定、写到固定路径（内容没变不重写、不含用户内容，写完不删，写入磁盘带 BOM），这次的图片路径（base64）、HTML、纯文本写进 `note-tidy-clipboard.json/.html/.txt` 三个固定名文件、由脚本按 `-PayloadPath` 参数读，执行完即删；**工作区就绪之后**由 `scheduleClipboardPrewarm` 接着空执行一次（`prewarmClipboard`），把系统判定的那 10 秒放到后台：拉起子进程与脚本判定的耗时不受插件控制，放在加载阶段会拖长 Obsidian 计的插件加载时间（见 `cross.startup-load`）。`.NET` 的 `DataObject` **不能**用来写 CF_HTML：`SetData` 一个 byte[] 进去，写进剪贴板的是字符串 `"System.Byte[]"`（本机实测），而且格式顺序也不听我们的（实测 `CF_HDROP` 打头）',
			},
			{
				id: 'image.copy-shortcut',
				name: '接管 Ctrl+C：正文里选中图片时按插件的方法复制文件（可选项，默认关）',
				spec: null,
				status: 'done',
				switchKeys: ['takeOverCopyShortcut'],
				impl: {
					file: 'src/ui/copy-shortcut.ts',
					symbols: ['registerCopyShortcut', 'isCopyShortcut'],
				},
				tests: ['test/copy-shortcut.test.ts'],
				note: '正文里的 `![[图.png]]` 是**文本**，系统 Ctrl+C 复制的是那串链接 —— 粘到文件夹里得到的是一个文件名的字符串，粘到聊天窗口里也只是一行字。开了这个开关后，在编辑器里按 Ctrl+C（macOS 的 ⌘C 同样算）改走「复制图片」那种方式：选中的图片优先，选区里没图就看光标下那一张；**选区里还有文字时连文字一起复制**（图文混排，见 `image.copy-rich`）。**只在编辑器里抢**（事件源要有 `.cm-editor` 祖先）：输入框、设置面板、其它插件的按钮一律放行。判定集中在 `isCopyShortcut`：带 Shift / Alt 的不抢（Ctrl+Shift+C 在 Obsidian 里另有命令）、输入法组词中不抢。取得就 `preventDefault` + `stopPropagation`，免得 Obsidian 自己再复制一遍把文件挤掉',
			},
			{
				id: 'image.copy-rich',
				name: '图文混排复制：选区里既有文字又有图片时，聊天窗口里贴出"文字 + 图片"',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/image/rich-copy.ts',
					symbols: [
						'hasTextBesidesImages', 'fileUrlOf', 'escapeHtml', 'buildHtmlFragment', 'buildClipboardHtml',
						'buildRichContent', 'imageSourceMap', 'dataUriOf', 'mimeTypeOf', 'utf8Length',
						'MAX_EMBED_BYTES', 'MAX_EMBED_TOTAL_BYTES',
					],
				},
				tests: ['test/rich-copy.test.ts'],
				note: '选区里既有文字又有图片时，这一份只写 **HTML（CF_HTML）与纯文本**：粘贴到 QQ / 微信 后就是"文字 + 图片"。**纯图片仍然写入文件列表**（文件夹里能粘出文件，行为不变）。四条规矩：① **混排里绝不能有文件列表**（2026-09 用户实测：只放 CF_HDROP 时 粘贴到 QQ 后只有图片、没有文字 —— 它的粘贴处理是先看有没有文件，有文件就直接当图片上传，那段文字根本没机会出现）；代价是混选复制粘不到文件夹里，要图片文件就选纯图片；② **图片内嵌成 data URI**：QQ NT / 微信 是浏览器内核，从非 file 页面加载 `file:///` 子资源会被安全策略拦截（图片无法显示），读不到 / 后缀不支持识 / 单张超 `MAX_EMBED_BYTES` / 合计超 `MAX_EMBED_TOTAL_BYTES` 时才退回 `file:///`；③ **CF_HTML 是 UTF-8 字节流**，头里的 StartHTML / EndHTML / StartFragment / EndFragment 是**字节**偏移、补零到固定宽度（10 位），中文一个字三字节 —— 按字符数算就会错位，程序解析出来是乱码（社区里"粘贴后是问号"就是这个）；④ 混排时**一份位图都不放** —— 剪贴板里只要有 CF_BITMAP，微信 / 企业微信 就不再解析 HTML，粘贴后只剩一张图。写剪贴板的那一端见 `clipboard.ts` 的 `buildRichScript`',
			},
			{
				id: 'image.copy-menu',
				name: '本插件的右键菜单项：复制图片 / 快速设置图片大小 / 快速修复聊天记录 / 管理入口（只插自己的项，不接管菜单）',
				spec: null,
				status: 'done',
				switchKeys: [
					'imageMenuCopyItem', 'imageMenuQuickSizeItem', 'imageMenuQuickFixItem', 'imageMenuManageItem',
					'fileMenuImageSubmenu', 'fileMenuTextSubmenu', 'menuHiddenItems',
				],
				impl: {
					file: 'src/ui/image-menu.ts',
					symbols: [
						'registerImageMenu', 'ownMenuEntries', 'addOwnMenuItems', 'addedCommandEntries', 'editorImageRefs',
						'copyMenuTitle', 'lastDetectedMenuItems', 'lastDetectedMenuEntries', 'recordDetectedMenuItems',
						'recordDetectedMenuEntries', 'MANAGE_MENU_TITLE', 'QUICK_SIZE_MENU_TITLE', 'QUICK_FIX_MENU_TITLE',
						'OWN_ITEMS', 'OWN_ITEM_SCOPES', 'OWN_ITEM_COMMANDS',
					],
				},
				tests: ['test/image-menu.test.ts'],
				note: '**不接管菜单**：Obsidian 没有"往原生菜单追加一项"的接口，社区里的图片插件基本都自己弹一份（`preventDefault` 掉原生的），代价是原生项与其它插件的项全没了 —— 这里只往里插自己的项。两个加法：笔记正文走官方的 `editor-menu`（只追加）；图片 / 文件夹菜单靠 menu-injector 在菜单显示时插，显示之后把我们自己的项**重排到最前面**（`moveOwnItemsFirst`，同一个任务里做完、浏览器还没绘制，用户看不到跳动）。菜单项一律带"（Note Tidy）"：原生菜单里本来就有"复制图片"，且那个是位图版。**本插件自己的项只处理自己的开关，绝不走"按标题隐藏"那种方式** —— 否则标题一旦进了隐藏名单，"管理右键菜单"就再也点不开、「图片功能」二级栏也会被移除（2026-09 实际出现过这个坑）。`OWN_ITEMS` / `OWN_ITEM_SCOPES` / `OWN_ITEM_COMMANDS` 是这六项的单一数据源（图标与说明 / 出现在哪几层 / 对应哪条命令，二级栏是容器所以命令为 null），管理面板与 `test/commands.test.ts` 都按它核。**「快速修复聊天记录」是两步连做**：转换本文件内的外部图片（`image.transfer-*`）+ 修一遍排版（`text.*`），只给单篇笔记（笔记 / 图片菜单里是 `QUICK_FIX_MENU_TITLE`，文件菜单的「文本排版」二级栏里单文件时也有一条），两步在同一个批量壳里执行 —— 壳里有互斥锁，分两次调用第二次会被挡掉',
			},
			{
				id: 'image.copy-menu-source',
				name: '图片右键菜单取哪几张：有选区按选区，没有选区按点中的图片',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/ui/image-menu.ts',
					symbols: ['pickImageScopeRefs', 'selectedImageRefs', 'editorImagePicks'],
				},
				tests: ['test/image-menu.test.ts'],
				note: '2026-11 用户报"全选之后右键复制图片，只得到一两百张，笔记里是六百多张"：图片菜单原来从渲染出来的 `<img>` 取图，而实时预览只把视口内的行渲染成 DOM，张数随滚动位置与点击位置变化，复制进剪贴板的确实只有这些。现在编辑视图（源码 / 实时预览）改用编辑器**选区**，与状态栏、笔记菜单、Ctrl+C 同一份来源；阅读视图没有编辑器选区，只能看 DOM 选区跨过的图片；两种情况下没有选区都只复制点中的图片。**随后又收到反馈"复制一张后，右键另一张缩略图，粘出来还是第一张"**：没有选区时 `editorImagePicks` 会退回光标所在的那一条图片引用，而实时预览里点击图片、滚动滚轮都不会移动光标，光标停在上一次点击的图片上时，菜单会复制该图片。现在菜单只取**真正的选区**（`selectedImageRefs`：只处理 `getCursor("from")` 到 `("to")` 之间的正文，光标位置不算），选区里没有图片也回退到点中的图片。判定逻辑收在纯函数 `pickImageScopeRefs` 里，`test/image-menu.test.ts` 的"图片菜单取图"一节验证',
			},
			{
				id: 'image.menu-injector',
				name: '菜单观察与插项：接 Menu.prototype + 实例两层，三个菜单各自记录与过滤',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/ui/menu-injector.ts',
					symbols: [
						'installMenuInjector', 'observeMenuInstance', 'moveOwnItemsFirst', 'removeHiddenItems',
						'seenMenuItemTitles', 'probeMenuItemTitle', 'markOwnMenuItem', 'OWN_MENU_ITEM_CLASS',
					],
				},
				tests: ['test/image-menu.test.ts', 'test/menu-commands.test.ts'],
				note: '**两层**：`installMenuInjector` 接 `Menu.prototype`（对与插件使用同一个 Menu 类的菜单有效，图片菜单即属于这种方式），`observeMenuInstance` 接 Obsidian 通过 `editor-menu` / `file-menu` 传入的菜单实例（编辑器菜单、文件菜单不一定使用插件的 Menu 类，仅靠原型补丁无法读取它添加的项，2026-09 笔记菜单一直为空即由此导致）。两层都做四件事：记录菜单项与来源、添加本插件的项并**移到最前**（`moveOwnItemsFirst`：`addItem` 只能向后追加，顺序只能在显示之后通过 DOM 重排）、按 `menuHiddenItems` 过滤、以及**显示后按标题移除隐藏项**（`removeHiddenItems`）。最后一条是必需的：新增链接、新增外部链接、文本格式、段落设置等项在事件传入菜单之前就已添加，无法在 `addItem` 阶段过滤（2026-09 用户报告"关不掉"）。原型层：右键按下时记录本次右键上下文 → 记录期间**每份菜单各记录一份清单** → `show*` 时**只处理将要显示的那份菜单**（不能取第一份：编辑器菜单的二级菜单，正文 / 1~6 级标题 / 引用 / 任务列表 / 表格 / 脚注 / 标注，可能比主菜单先创建，2026-09 的 bug）；二级菜单在之后才弹出，因此作用域沿用 30 秒（`STICKY_SCOPE_MS`），这一层也按同一份名单过滤。创建菜单项时读取调用栈中的 `plugin:` 帧记录来源（跳过本插件注入层）；`setSectionSubmenu` 配置的子菜单容器在配置时记录标题与来源，管理面板按来源分组。检测结果按用户看到的顺序给出（DOM 顺序优先），并且**被隐藏名单拦截或移除的项要补回检测结果**（`seenMenuItemTitles`：原型层在 `addItem` 与移除时各记录一条，实例层补读 DOM 时合并回来；不补充的话，关闭一项后它会从菜单清单中消失，管理面板上再也找不到对应开关，2026-09 用户报告的文件夹菜单「删除」）。两层都失效时的表现容易辨认：右键看不到本插件的项、管理面板里也检测不到任何项',
			},
			{
				id: 'image.menu-hidden',
				name: '隐藏名单：`作用域：标题` 的解析与生成（不写作用域按图片算）',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/ui/menu-hidden.ts',
					symbols: ['MENU_SCOPES', 'MENU_SCOPE_LABELS', 'parseHiddenItems', 'serializeHiddenItems', 'isHiddenItem', 'withHiddenItem', 'menuItemsForPanel'],
				},
				tests: ['test/menu-hidden.test.ts'],
				note: '三个菜单各一份名单，存成一段文本（`menuHiddenItems`）：每行「作用域：标题」，作用域写 图片 / 笔记 / 文件夹（英文 key 也支持）；**不写作用域的按图片算** —— 最早的版本只支持图片菜单、写的就是裸标题，这样老数据不用迁移。只按标题原文匹配，所以本插件自己那些带动态数字的项不进这份名单。面板列的是 `menuItemsForPanel`（检测到的 + 名单里的）：**名单里那些这次检测不到的也必须列出来** —— 隐藏是靠"把项从菜单里移除"实现的，移除就检测不到，只列检测结果的话用户关掉一项就再也找不到那个开关（2026-09 的 bug）',
			},
			{
				id: 'image.menu-source',
				name: '菜单项来源识别：调用栈里的 plugin: 地址给出添加项的插件，跳过本插件注入层，否则算 Obsidian 原生',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/ui/menu-source.ts',
					symbols: [
						'sourceFromStack', 'sourceOfCommand', 'menuSourceLabel', 'menuSourceKey',
						'sourceSortRank', 'pluginIdFromCommandId', 'pluginSource',
					],
				},
				tests: ['test/menu-commands.test.ts'],
				note: 'Obsidian 的菜单接口不提供"这一项是谁加的"。社区插件以 `plugin:<encodeURIComponent(id)>` 作为源码地址加载，因此创建菜单项时读取 `new Error().stack` 的第一个 `plugin:` 帧即可得到插件 ID；解析时跳过本插件自己的注入层（proto 补丁与实例观察层都在调用栈里）。命令来源按命令 ID 的前缀查插件清单：前缀在 `app.plugins.manifests` 里算该插件，否则算 Obsidian 原生；命令已不存在且前缀也查不到时算未知来源。分组标题依次为本插件（`<插件名>（本插件）`）、`Obsidian 原生`、其它插件名、`来源未知`',
			},
			{
				id: 'image.menu-commands',
				name: '追加命令到右键菜单：每行「作用域：命令 ID」的清单、命令注册表视图、命令选择清单与菜单注入',
				spec: null,
				status: 'done',
				switchKeys: ['menuAddedCommands'],
				impl: {
					file: 'src/ui/menu-commands.ts',
					symbols: [
						'parseAddedCommands', 'serializeAddedCommands', 'withAddedCommand', 'createCommandRegistry',
						'buildCommandPickerGroups', 'resolveAddedCommands', 'commandIsAvailable', 'pluginNamesFromApp',
					],
				},
				tests: ['test/menu-commands.test.ts'],
				note: '设置字段 `menuAddedCommands` 每行保存一条 `作用域：命令 ID`（作用域写 图片 / 笔记 / 文件夹或英文 key；未写作用域时按图片处理；命令 ID 本身含冒号，只按第一个冒号拆分作用域）。命令清单从 `app.commands.commands` 读取（不按当前视图过滤，编辑器命令可在任何菜单中预先配置）；命令选择弹窗按来源分组，排除已加入当前菜单的命令，支持按名称、来源与 ID 搜索。菜单显示时 `addedCommandEntries` 为每个存在的命令生成菜单项：名称取 `command.name`，未提供图标时使用 `command`；`checkCallback(true)` 返回 false 或抛出异常时菜单项置灰；点击时调用 `commands.executeCommandById`。命令项带本插件标记，不进入隐藏名单，也不混入检测结果；命令不存在时跳过插入，管理面板保留一条可移除的不可用记录',
			},
			{
				id: 'image.menu-panel',
				name: '右键菜单管理面板模型：三类条目按来源分组、检测项含已隐藏项、搜索过滤与空态计数',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/ui/menu-panel.ts', symbols: ['buildMenuPanel'] },
				tests: ['test/menu-panel.test.ts'],
				note: '`buildMenuPanel` 是纯函数：把本插件自有项、追加命令（`resolveAddedCommands`）、检测项与隐藏名单（`menuItemsForPanel`）合并成面板条目，按来源分组排序（本插件、Obsidian 原生、其它插件按显示名、来源未知），组内先列自有项，再列追加命令，最后列检测项；追加命令带「已添加」标记与移除按钮，命令缺失或检查回调不可用时给出说明。搜索按标题、说明、来源名称匹配（多个关键词同时命中），返回总数、匹配数与 `detectedEmpty`；检测项与隐藏名单都为空时面板显示"还没有检测到…"提示',
			},
			{
				id: 'image.menu-manage',
				name: '右键菜单管理面板与添加命令弹窗：按 图片 / 笔记 / 文件夹 分页、来源分组标题、搜索与固定底部操作区',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/ui/menu-manage-modal.ts', symbols: ['MenuManageModal', 'MenuManageModalOptions'] },
				tests: ['test/menu-hidden.test.ts', 'test/menu-panel.test.ts'],
				note: '清单来自最近一次右键（image-menu.ts 与 menu-injector 在记录右键上下文期间看到的项与来源，含 Obsidian 原生项与其他插件添加的项），按 图片 / 笔记 / 文件夹 三个页签列出，打开时选中传入的作用域（命令面板入口取第一个检测到的菜单）。每页按来源分组（`Note Tidy（本插件）`、`Obsidian 原生`、其他插件名、`来源未知`），列表包含检测到的项，并保留隐藏名单中的项（`menuItemsForPanel`）：关闭的项在菜单中已被移除，仅列检测结果会使它消失，用户无法重新打开（2026-09 用户报告"右键文件夹没有删除这个选项了，管理面板里也找不到"；名单一直保存在设置里，是面板没有列出它）。因此面板中关闭的项一直以关闭状态列出，可随时重新打开；底部另有「全部恢复显示」按钮（清空隐藏名单），用于清除旧版本累积的记录。**开关一律"开启 = 显示"**：早先实现为"勾选 = 隐藏"，用户把"开启管理菜单"理解为勾选，关闭了自己的入口（2026-09 的 bug）。本插件自有项使用各自的开关，追加命令使用移除按钮，两者都不进入隐藏名单。每页工具栏右侧有「添加命令…」按钮，打开 `MenuCommandPickerModal`（按来源分组并支持搜索的命令列表）；列表区与命令列表区各有搜索框（匹配标题、说明、来源名称或命令名称），底部固定「全部恢复显示」与「完成」。面板只负责开关、追加命令与写回设置，菜单逻辑不在面板中；入口是三个右键菜单里的"管理右键菜单…（Note Tidy）"与命令面板的同名命令（该命令没有菜单入口，在 test/commands.test.ts 的 PANEL_COMMANDS 中登记）',
			},
		],
	},
	{
		heading: '排版格式 · 标点与符号',
		rules: [
			{
				id: 'punct.half-width',
				name: '半角标点 `, . ! ? :` 前不留空格、后空一格',
				spec: { path: S.enSymbol, item: 1 },
				status: 'done',
				switchKeys: ['spacingHalfPunct'],
				impl: { file: 'src/text/symbols.ts', symbols: ['SYMBOL_RULES'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'punct.quote',
				name: '包裹符号：引号自己不添空格（内侧贴紧，外侧按「分隔语言」办）',
				spec: { path: S.punctGeneral, item: 3 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: {
					file: 'src/text/symbols.ts',
					symbols: ['OPEN_QUOTE_RULE', 'CLOSE_QUOTE_RULE'],
				},
				tests: ['test/spacing.test.ts'],
				note: '与 punct.bracket 同一条语义：**包裹符号自己不添空格** —— 内侧贴紧（`" 引文 "` → `"引文"`、`" + "` → `"+"`），外侧不主动加也不删语言自带的词距（中文旁贴紧 `他说 "你好" 了` → `他说"你好"了`；西文旁留一格 `He said "hello" loudly`，那是英文词距）。落单的引号（`2" 的管子`）不成对，一个字符都不动',
			},
			{
				id: 'punct.ellipsis',
				name: '`...` 前后不留空格',
				spec: { path: S.enSymbol, item: 2 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: { file: 'src/text/spacing/tokenize.ts', symbols: ['markEllipsisRuns'] },
				tests: ['test/spacing.test.ts'],
				note: '2026-09 规范重排后「英文符号」只剩两条（原来第 3 条的位置），这条跟着挪到第 2 条',
			},
			{
				id: 'punct.en-modifier',
				name: '英文里修饰符号与所修饰的词看作整体（`he is the "man"` 周围保留词距）',
				spec: { path: S.punctGeneral, item: 3 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: {
					file: 'src/text/symbols.ts',
					symbols: ['OPEN_QUOTE_RULE', 'CLOSE_QUOTE_RULE'],
				},
				tests: ['test/spacing.test.ts'],
				note: '实现机制是 SymbolRule.scope = latin：修饰符号的 `space` 只对**西文内容**生效 —— 所以英文旁按词距留一格（`he is the "man"` 原样；漏了就补，`the"man"` → `the "man"`），中文旁贴紧（`他说 "你好" 了` → `他说"你好"了`）。中文侧写的是「内外均没有空格」（标点符号·概论 3 的包裹符号子条目），英文侧写的是这条 —— 两句话说的是同一件事的两面',
			},
			{
				id: 'punct.bracket',
				name: '包裹符号：括号自己不添空格（内侧贴紧，外侧按「分隔语言」办）',
				spec: { path: S.punctGeneral, item: 3 },
				status: 'done',
				switchKeys: ['spacingBracketInner'],
				impl: {
					file: 'src/text/spacing/gap.ts',
					symbols: ['decideGap'],
				},
				tests: ['test/spacing.test.ts'],
				note: '「内外均没有空格」的意思是**包裹符号自己不添空格**，不是"把外侧已有的空格也删掉"：内侧的填充空格删掉（`( x )` → `(x)`），外侧不主动加、也不删**语言自带**的词距 —— 西文旁那一格是英文词距（`appendix (page 3)`），中文旁本来就没有（`中文 (说明)` → `中文(说明)`、`he said 你好(nihao)`）。`||` 这种包裹符号另见 punct.package',
			},
			{
				id: 'punct.package',
				name: '包裹符号 `||` 前后不加空格（`范数 ||x||` 的外侧留白不删）',
				spec: { path: S.punctGeneral, item: 3 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: { file: 'src/text/symbols.ts', symbols: ['PACKAGE_RULE'] },
				tests: ['test/spacing.test.ts'],
				note: '连续两个及以上的 `|` 整体当包裹符号，按「标点符号·概论 3」的包裹符号子条目贴紧；外侧给 `keep`：紧贴内容那一侧本来就贴着，而"范数 ||x|| 的写法"这种外侧留白属于文字间距规则，包裹符号不该去删它',
			},
			{
				id: 'punct.full-width',
				name: '全角标点两侧不留空格（引号与书名号内部除外）',
				spec: { path: S.cnSymbol, item: 1 },
				status: 'done',
				switchKeys: ['spacingFullPunct'],
				impl: { file: 'src/text/spacing/tokenize.ts', symbols: ['classifyChar'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'punct.language-switch',
				name: '标点全半角按语境切换（中文句用全角、英文句用半角）',
				spec: { path: S.punctGeneral, item: 1 },
				status: 'done',
				switchKeys: ['spacingHalfToFullPunct'],
				impl: {
					file: 'src/text/spacing/tokenize.ts',
					symbols: ['convertHalfPunct', 'convertFullPunct', 'sentenceLanguages'],
				},
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'punct.symbol-adjacent',
				name: '符号与符号之间没有空格（`,：`、`(+)`、`"+"`）',
				spec: { path: S.symbolInteraction, item: 1 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
				note: '符号紧挨括号时交给括号规则：`(不是!)` 的 `!` 不会把右括号顶出一格，`(!注意)` 也不会在左括号后面加空格（2026-12 统一发帖格式时发现签名 `(…!)` 被改成 `(…! )`）',
			},
			{
				id: 'symbol.cjk-adjacent',
				name: '中文与符号之间不加空格（`瑞克&莫蒂`）',
				spec: { path: S.symbolInteraction, item: 2 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: { file: 'src/text/symbols.ts', symbols: ['SYMBOL_RULES'] },
				tests: ['test/spacing.test.ts'],
				note: '实现方式是 SymbolRule.scope = latin：`space` 只对西文内容生效，中文旁与符号旁一律贴紧',
			},
			{
				id: 'symbol.ampersand',
				name: '`&` 与前后内容之间留一格（正文里只与西文内容留）',
				spec: { path: S.commonSymbol, item: 2 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: { file: 'src/text/symbols.ts', symbols: ['SYMBOL_RULES'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'symbol.dollar-inside',
				name: '`$` 内侧永远不空（Obsidian 能否识别出公式的前提）',
				spec: { path: S.commonSymbol, item: 2 },
				status: 'done',
				switchKeys: ['spacingMathText'],
				impl: {
					file: 'src/text/inline-scan.ts',
					symbols: ['readInlineMath'],
				},
				tests: ['test/spacing.test.ts', 'test/latex-layout.test.ts'],
				note: '识别规则只有一份（inline-scan 的 readInlineMath），公式排版 latex.ts 判断行内公式收尾也用它 —— 2026-09 收敛后不再各写一份',
			},
			{
				id: 'symbol.modifier',
				name: '修饰符号不加空格（`^`、单独一个 `|`）',
				spec: { path: S.commonSymbol, item: 4 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: {
					file: 'src/text/symbols.ts',
					symbols: ['SYMBOL_RULES', 'STANDALONE_PIPE_RULE'],
				},
				tests: ['test/spacing.test.ts'],
				note: '包裹符号（`()`、`||`、引号）归在「标点符号·概论 3」的包裹符号子条目下，见 punct.bracket、punct.quote 与 punct.package',
			},
			{
				id: 'symbol.relation',
				name: '运算 / 关系符号与前后内容之间加空格（`→`）',
				spec: { path: S.mathSymbol, item: 4 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: {
					file: 'src/text/latex.ts',
					symbols: ['RELATION_COMMANDS', 'RELATION_CHARS', 'separator'],
				},
				tests: ['test/spacing.test.ts', 'test/latex-layout.test.ts'],
			},
			{
				id: 'symbol.spacing-command',
				name: '空格符号看作空格，与前后相连（`x\\, dr`）',
				spec: { path: S.commonSymbol, item: 3 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: {
					file: 'src/text/latex.ts',
					symbols: ['SPACING_COMMANDS', 'SINGLE_SPACING_COMMANDS', 'isSpacingOnly', 'splitGluedSpacing'],
				},
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'symbol.no-rule',
				name: '符号表里没有的符号一律不动（`~`、`-` 连字符）',
				spec: { path: S.commonSymbol, item: 6 },
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
				note: '规范第 6、7 条要求 `~`、`-` 两边不加空格，实现方式是**故意不进符号表**（见 symbols.ts 表后的说明）：既不添空格，也不删作者写的空格 —— `甲 ~ 乙` 与 `甲~乙` 都原样保留（`约 ~5 个` 里少掉的那一格来自"中文 ↔ 数字"规则，与 `~` 无关）。排版不替作者补他没写的东西，也不删他写的东西',
			},
		],
	},
	{
		heading: '排版格式 · 文字与数字',
		rules: [
			{
				id: 'text.cjk-latin',
				name: '中文 ↔ 英文之间空一个字宽',
				spec: { path: S.textGeneral, item: 1 },
				status: 'done',
				switchKeys: ['spacingCjkLatin'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
				note: '行内代码、双链、链接、标签与英文等价（标记命名 10）',
			},
			{
				id: 'text.cjk-digit',
				name: '中文 ↔ 数字之间不留空格（`第 3 章` → `第3章`）',
				spec: { path: S.digit, item: 2 },
				status: 'done',
				switchKeys: ['spacingCjkDigit'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'text.latin-digit',
				name: '英文 ↔ 数字之间：默认保持原样（专有名词优先）',
				spec: { path: S.digit, item: 3 },
				status: 'done',
				switchKeys: ['spacingLatinDigit'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'text.math-gap',
				name: '行内公式 ↔ 文字之间空一格（只动 `$` 外面）',
				spec: { path: S.textGeneral, item: 1 },
				status: 'done',
				switchKeys: ['spacingMathText'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'text.digit-unit',
				name: '数字 ↔ 单位之间空一格（单位须在词表里）',
				spec: { path: S.mathSymbol, item: 2 },
				status: 'done',
				switchKeys: ['spacingDigitUnit'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['UNITS', 'decideGap'] },
				tests: ['test/spacing.test.ts'],
			},
			{
				id: 'text.proper-noun',
				name: '专有名词的空格以原有形式为准（《新 吊带袜天使》）',
				spec: { path: S.textGeneral, item: 4 },
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/text/spacing/tokenize.ts',
					symbols: ['markTitlePieces'],
				},
				tests: ['test/spacing.test.ts', 'test/text-math.test.ts'],
				note: '中文与中文之间的空格不动；书名号与引号内部的字符一个都不动（math-wrap.ts 的 protectTitles 同理）',
			},
			{
				id: 'text.english-word',
				name: '带其他符号的英文词按单词整体处理（`GPT4`、`v1.2.2`）',
				spec: { path: S.textGeneral, item: 1 },
				status: 'done',
				switchKeys: ['spacingCjkLatin'],
				impl: {
					file: 'src/text/spacing/tokenize.ts',
					symbols: ['markAlphanumericWords', 'markAbbreviationPieces'],
				},
				tests: ['test/spacing.test.ts'],
				note: '原来对着 `文字格式 / 英文` 第 1 条；2026-09 规范把「英文」那一节整节删了（内容并在 `文字格式 / 概论` 第 1 条：「中英文和数字、符号等混用作专有名词，视为一个整体」），出处跟着挪过去',
			},
			{
				id: 'text.chapter-title',
				name: '章节 / 课次 / 附录这类标题标记与标题内容之间空一格（`第一章矩阵` → `第一章 矩阵`）',
				spec: { path: S.textChinese, item: 1 },
				status: 'done',
				switchKeys: ['spacingChapterTitle'],
				impl: {
					file: 'src/text/chapter-title.ts',
					symbols: ['chapterMarkers', 'chapterGap', 'appendixLabelPiece'],
				},
				tests: ['test/spacing.test.ts', 'test/text-math.test.ts'],
				note: '识别两种标记：`第` + 序号 + 章 / 课 / 节 / 讲 / 篇、`附录` + 序号（`附录A` `附录1` `附录一`；**序号必填** —— `附录矩阵的证明` 这种不写序号的标题识别不出来，因为「附录里的内容」这类普通句子与它没有区别）。判定只有 chapter-title.ts 一份：分词器按 chapterMarkers 把标记与内容切成两块（中文本来连成一段切不开）再由空格判定补那一格；智能公式（math-wrap.ts）也得先用它把那一格补上，否则 `附录A矩阵` 里的 `A` 会先被包成 `$A$`，标记不再相连、这条规则就再也识别不出来。标记后面是标点（`第一章、矩阵`）或连接词（`第一章的用法`）、或标记后面没有内容（整行只有 `第一章`）时不补',
			},
			{
				id: 'text.use-space-sparingly',
				name: '不要滥用空格：空格只用来分隔不同语言的内容',
				spec: { path: S.punctGeneral, item: 3 },
				status: 'done',
				switchKeys: ['spacingSymbolPad'],
				impl: { file: 'src/text/spacing/gap.ts', symbols: ['decideGap'] },
				tests: ['test/spacing.test.ts'],
			},
		],
	},
	{
		heading: '排版格式 · 结构与顺序',
		rules: [
			{
				id: 'structure.tag-placement',
				name: '标签归位：写到内容最后，与正文空一格',
				spec: { path: S.tag, item: 1 },
				status: 'done',
				switchKeys: ['tagLayout'],
				impl: { file: 'src/text/tags.ts', symbols: ['formatTags', 'layoutBlock', 'stripTags'] },
				tests: ['test/tags.test.ts'],
			},
			{
				id: 'structure.tag-sort',
				name: '同一处的多个标签按首字母排序',
				spec: { path: S.general, item: 1 },
				status: 'done',
				switchKeys: ['tagSort'],
				impl: { file: 'src/text/tags.ts', symbols: ['orderTags'] },
				tests: ['test/tags.test.ts'],
				note: '2026-10 规范把「并列内容排序」并成 `格式 / 概论` 第 1 条（原来是第 4 条），出处跟着改过来 —— 条目的内容还是"按首字母排序"这一条',
			},
			{
				id: 'structure.block-sort',
				name: '内容板块按首字母排序（只在同类相邻块之间）',
				spec: { path: S.general, item: 1 },
				status: 'done',
				switchKeys: ['blockSort'],
				impl: { file: 'src/text/block-sort.ts', symbols: ['sortContentBlocks'] },
				tests: ['test/block-sort.test.ts'],
				note: '出处同 `structure.tag-sort`：2026-10 规范重排后「并列内容排序」是 `格式 / 概论` 第 1 条',
			},
			{
				id: 'structure.collate',
				name: '首字母比较：中文按拼音、数字按数值、大小写与全半角不敏感',
				spec: { path: S.general, item: 1 },
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/text/collate.ts', symbols: ['compareByFirstLetter'] },
				tests: ['test/tags.test.ts', 'test/block-sort.test.ts'],
				note: '出处同 `structure.tag-sort`。⚠️ 规范里数字的顺序有两处口径：`格式 / 概论` 第 1 条写"字母-中文-符号（数字），长数字在前，短数字在后"，而 `概论` 第 5 条写"短数字-长数字-英文首字母-中文首字母"；实现按 `Intl.Collator` 的 `numeric: true`（数字按数值、从小到大）走，与两处都不完全一致 —— 定稿后这里要跟着改',
			},
			{
				id: 'structure.indent',
				name: '行首缩进归一：4 个空格算一个 tab，零散空格删掉',
				spec: { path: S.commonSymbol, item: 1 },
				status: 'done',
				switchKeys: ['textLeadingIndentFix'],
				impl: { file: 'src/text/indent.ts', symbols: ['fixLeadingIndent', 'resolveLeadingIndentMode'] },
				tests: ['test/text-layout.test.ts'],
				note: '规范「通用符号 1」只定了 tab 的宽度（一个 tab 4 个字宽），"哪些空格删、列表子项保留、标记空白"是实现约定（另见 structure.markers）。`off` 同时是整块文本排版的总开关',
			},
			{
				id: 'structure.markers',
				name: '块级标记空白：引用 `>` 后补空格、列表与标题符号后的多个空格收成一个',
				spec: null,
				status: 'done',
				switchKeys: ['textLeadingIndentFix'],
				impl: { file: 'src/text/markers.ts', symbols: ['fixBlockMarkers'] },
				tests: ['test/markdown-markers.test.ts'],
				note: '原来对着 `命名 / 标记命名` 第 15 条；2026-09 规范重排后那一节整节删掉了（规范里现在只剩 `格式 / markdown 格式` 的"列表支持缩进"一条），这条改成实现约定：引用 `>` 后补一格、列表与标题符号后的多个空格收成一个',
			},
			{
				id: 'structure.list-number',
				name: '列表序号整理：保证每个列表的首项编号是 1',
				spec: null,
				status: 'done',
				switchKeys: ['listRenumber'],
				impl: { file: 'src/text/list-numbering.ts', symbols: ['fixListNumbers'] },
				tests: ['test/list-numbering.test.ts'],
				note: '规范里没有"序号从 1 开始"这一条；相关的是 数字格式 第 1 条（需要用几位数字就占几位）—— 实现照此不加前导零。首项已经是 1 的列表一律不动（`1. 1. 1.`、`1. 5. 9.` 都是作者故意写的形态，block-sort.ts 的编号整理也保留这两种）',
			},
			{
				id: 'structure.heading-level',
				name: '标题级别整理：子标题与父标题恰好差一级',
				spec: null,
				status: 'done',
				switchKeys: ['headingLevelFix'],
				impl: { file: 'src/text/heading-levels.ts', symbols: ['fixHeadingLevels'] },
				tests: ['test/heading-levels.test.ts'],
				note: '规范里没有"父子标题差一级"这一条；相关的是 模板 / 内容模板应用 / 标题分级 第 1 条（引用其他笔记的标题内容时要额外写一个相同的标题防止分级错误）—— 所以首个标题的级别保持原样，只压缩父子之间的跳级。新级别全部从原始级别一次算出，多个标题同时改时不会互相串',
			},
			{
				id: 'structure.chat-log',
				name: '聊天记录排版：头部信息与正文缩进、图文顺序、消息间空行、相邻消息按时间排序、去掉 @ 提及',
				spec: null,
				status: 'done',
				switchKeys: [
					'chatShowUsername', 'chatShowDate', 'chatShowTime',
					'chatIndent', 'chatImageOrder', 'chatBlankLineBetweenMessages', 'chatSortByTime',
					'chatStripMentions', 'chatMentionNames', 'chatMergeSameUser', 'noteMenuPasteChatItem',
				],
				impl: {
					file: 'src/text/chat-log.ts',
					symbols: ['formatChatLog', 'resolveIndent', 'looksLikeChatLog', 'stripMentions', 'plainContentOptions', 'mergeSameUserMessages'],
				},
				tests: ['test/chat-log.test.ts'],
				note: '规范里没有对应条目；必须严格幂等（重复执行不能再产生空行或空格变化）。`looksLikeChatLog` 是"这段文本像不像聊天记录"的判定（时间戳锚点与排版共用一份正则），供粘贴自动修复用，见 `cross.auto-fix-paste`：**分两档** —— 带日期的头部一条就够（QQ 复制单条消息就是它），只有时分秒的头部要"独占行尾 + 下面还有正文"才算一条，其余形状两条才动手。「消息之间插入空行」（`chatBlankLineBetweenMessages`，默认关）是**总开关**，与头部信息开不开无关：关掉时相邻消息紧挨着，**源文里消息之间的空行也一并去掉**（QQ / 微信 复制出来的记录常带空行，2026-09 用户报告的"还是会产生空行"），打开时恰好留一行；中间夹着作者正文、或两条消息里有一条没有正文时不算"相邻消息"，该处空白原样保留。「相邻消息按时间排序」（`sortAdjacentMessages`）针对粘贴顺序与时间戳不一致的情况（一次选多条复制时后一条先生效，图片就执行到上一条文字上方）：只在"消息 + 纯空白 + 消息"的连续段内重排，中间夹着作者正文的段一律不动，段里时间戳形状不一致（有的写了日期、有的只有时分秒）也不排。「去掉 @ 提及」（`stripMentions`，默认关）删的是正文里的 `@昵称` —— 昵称在笔记里指不到具体的人；`@` 前面必须是行首或空白/标点（`foo@bar.com` 不动），整行只有提及的连整行去掉。「用户名列表」（`chatMentionNames`）补的是自动判断不了的昵称：一行一个名字，名字中间带空格（`@徐晃 何许人也`）时整段删掉；列表只作补充，没进列表的提及照旧按空白与标点删。列表里的短名不会截断更长的昵称：列表里只有「张三」时，`@张三丰` 交给通用取法整段删掉，不会留下「丰」。单条消息没有「昵称 + 时间」头部时（QQ 只复制一条就是它），粘贴那一步只删**行首**的提及（`stripLeadingMentions`），行中的 `@` 不动。「**同一个人连发多条合并成一条**」（`mergeSameUserMessages`，默认开）：只留第一条的头部、后面的正文接在它下面；两条之间只有空行也照样合并（QQ / 微信 复制出来常带空行），中间夹着作者正文则不合并。接续的是**记录下来的正文**（`OutputBlock.body`），不是"把消息块第一行当头部删掉" —— 用户名、日期、时间三项都不显示时（`plainContentOptions`，Ctrl+V 粘贴采用这套设置）消息块没有头部行，删掉第一行等于删掉正文第一行：2026-11 报告的"复制聊天记录粘贴后只剩一条"，原因是同一个人连发的第 2、3 条仅剩的那一行正文被当成头部删掉了。**正文边界只处理空行与下一条消息头部**：整篇排版时"这条消息的正文到哪儿结束"没有额外判据，作者自己接在消息下面写的行（`06集` 这类标题、自己插的图）与消息正文之间没有空行时会被算作正文 —— 这是已知取舍（不再加"看缩进猜作者"这类规则：猜错过两次），要精确控制就用 `cross.typeset-selection`（只排版选中的一段）。**末条消息不截断**：正文一直取到文末（遇空行才停），续行跟着一起缩进、也跟着这条消息按时间排序 —— 2026-09 以前只取第一个换行，续行以顶格原文留在消息外面，看着就是"最后一句话没有正确缩进"。**图片与文字处在同一行时图片单独占一行**：QQ / 微信 复制图文消息时，剪贴板 HTML 里 `<img>` 写在文字中间，粘进 Obsidian 之后图片链接与文字连在一行（2026-12 用户报告的"文字没到下一行"）；排版后图片单独占一行，图片前后的文字各占一行。这条规则不受「图文消息中图片的位置」控制 —— 该设置只决定图片排在文字上方还是下方。整行只有图片链接时不做改动：同一行连写两张图片仍占一行。**正文里的引用行**（QQ / 微信 的回复引用）按 `structure.quote` 排成「名字：内容」的行内代码，引用与解释之间不留空行。**两个粘贴入口共用这一套选项**：右键「粘贴为聊天记录」（命令 `paste-as-chat-log` → `ImageTasks.pasteAsChatLog`）用完整格式（头部按 `chatShowUsername` / `chatShowDate` / `chatShowTime` 显示）；Ctrl+V 粘进来的这一段使用 `plainContentOptions` —— 不显示用户名 / 日期 / 时间、消息之间不留空行、图文消息保持原顺序（图片顺序只属于聊天记录格式），缩进、按时间排序、去 @ 仍按这批设置，两处只有一份选项（设置面板「聊天记录格式」与「提取为纯内容的格式」两组分别管这两部分）',
			},
			{
				id: 'structure.quote',
				name: '引用行排版：`某人 说: 内容` 排成 `某人：内容` 的行内代码',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/text/quote.ts', symbols: ['formatQuoteLine'] },
				tests: ['test/bangumi.test.ts', 'test/chat-log.test.ts'],
				note: '规范里没有对应条目。聊天记录与 Bangumi 讨论复制出来的引用行都写成「名字、空格、说、冒号、内容」，由 `src/text/quote.ts` 统一排成「名字：内容」的行内代码，`chat-log.ts` 与 `bangumi.ts` 都调用它。改用行内代码有两条理由：`>` 引用块要求引用与上一行之间留空行，行内代码没有这个要求，引用下面的解释可以紧接着写（2026-12 用户要求「引用和引用的解释之间不再需要空行」）；引用内容不再参与空格排版，原文里中文与英文贴在一起时不会被补空格。认四种输入：复制品原样 `某人 说: 内容`、旧版本输出 `> “**某人** 说：内容”`、已经排好的 `` `某人：内容` ``（原样返回，重复排版不再产生改动）、以及没写 `说` 的 `名字：内容` 与 `名字 内容`。最后这种只在调用方给出的发言者名单里认 —— `chat-log.ts` 从消息头部取名字，`bangumi.ts` 取这个讨论的楼层作者，正文里的 `词语：底本`、`注意：先备份` 这类小标题不是人名，不改成引用；名字后面紧跟英文字母或数字的也不认，`KflhoTAT` 不会被当成 `Kflho`。转换时去掉 `说` 字。内容里有反引号时围栏加长，首尾是反引号或空格时两侧垫一个空格；`>` 引用块与已经带行内代码的行不动。',
			},
			{
				id: 'structure.bangumi-log',
				name: 'Bangumi 讨论排版：楼层头 / 贴贴计数 / 页面控件 / 签名 / 正文',
				spec: null,
				status: 'done',
				switchKeys: [
					'bangumiShowFloor', 'bangumiShowTime', 'bangumiShowSignature',
					'bangumiStripReactions', 'bangumiStripSmiles', 'bangumiLinkUsers',
					'bangumiBlankLineWithinPost', 'bangumiBlankLineBetweenPosts',
				],
				impl: {
					file: 'src/text/bangumi.ts',
					symbols: ['formatBangumiLog', 'parseBangumiText', 'formatBangumiPosts', 'looksLikeBangumiLog'],
				},
				tests: ['test/bangumi.test.ts'],
				note: '规范里没有对应条目（这是把网页讨论页整理成笔记的约定）。从 bgm.tv 讨论页复制出来的纯文本：楼层头 `#3 - 2025-9-15 20:15`（**只有时分、没有秒**，所以不会被 QQ 聊天记录的时间戳正则误判）、`...` 折叠标记、子回复的 `回复` 控制、`用户名 (签名)`、正文、末尾的贴贴计数（1–4 行纯数字）与 `36 回复` / `收集` / `贴贴` / `顺序` 页面控件。**贴贴计数只去掉块尾连续纯数字（最多 8 行）**，正文中间的数字行不动；代价是"整条回复正文恰好只有数字"会被当成计数去掉（这种回复没有讨论价值，接受）。主题标题只在"第一个楼层是 `#1`、楼层头之前恰好只有一行、那行不像 Markdown 结构"时去掉 —— 把讨论页粘在已有笔记中间时不误删作者正文。输出与聊天记录同一格式（2026-12 用户要求统一发帖与聊天记录的格式）：每条回复的第一行是 `名字(签名)：`（全角冒号；网页导入选了「用户名带主页链接」时名字是 Markdown 链接），正文每行去掉首尾空白后按「正文缩进」设置缩进，引用行按 `structure.quote` 排成行内代码，楼层号与楼层时间写在正文之后（`#3 · 2025-09-15 20:15`，两项都关时整行不写）。楼层内部默认不空行（`bangumiBlankLineWithinPost`），不同楼层之间默认留一行（`bangumiBlankLineBetweenPosts`）。末条消息的正文一直取到文末（与 `structure.chat-log` 同一个取舍，要精确控制就用「排版选中内容」）。`looksLikeBangumiLog` 供粘贴自动修复用：两个楼层就识别，单个楼层要带 `...` / 贴贴 / 控件之一。',
			},
			{
				id: 'cross.bangumi-import',
				name: '从 Bangumi 网页导入讨论到当前笔记（命令面板，用户主动联网）',
				spec: null,
				status: 'done',
				switchKeys: ['bangumiImageMode', 'bangumiTitleMode'],
				impl: {
					file: 'src/text/bangumi-page.ts',
					symbols: ['parseBangumiPage', 'parseBangumiUrl', 'htmlToMarkdown', 'extractBangumiPageUrls'],
				},
				tests: ['test/bangumi.test.ts', 'test/commands.test.ts'],
				note: '命令 `import-bangumi-topic`：弹窗收网址 → `requestUrl` 抓 HTML → 正则切 `div#post_<id>`（主楼 / `row_reply` / `sub_reply_bg`）→ `parseBangumiPage` → `formatBangumiPosts` → 执行一次 `formatNoteText` → `editor.replaceSelection` 插到光标。**只在用户点命令、填网址并确认后联网**，失败给 Notice。网页里贴贴计数是 `div.likes_grid` + 页面脚本 `data_likes_list` 渲染的，解析时整块跳过，所以网页导入这条处理路径从源头就没有贴贴。只支持 `bgm.tv` / `bangumi.tv` 的 `group/topic/<id>` 与 `subject/topic/<id>`；其他页面提示暂不支持。**分页**：`extractBangumiPageUrls` 从每页的 `?page=N` 链接抽出后续页（同 host、同 path、去重、排除当前页），`fetchAndInsertBangumi` 顺序抓完再合并；上限 50 页，后续页失败则保留前面已抓到的内容并提示。**图片**：`bangumiImageMode` 默认 `link`（保留远程链接）；选 `import` 时静态图片使用 `transferRemoteImagesInText`（复用 `importImageBytes` 的命名 / 转格式），GIF、视频、iframe 始终保留链接。**标题**：`bangumiTitleMode` 默认 `none`；`heading` 在正文前插二级标题，`rename` 用安全化后的主题标题重命名当前文件（重名追加序号），不改其它文件。网页快照（真实页面结构）在 `test/fixtures/bangumi_group_topic.html`。',
			},
			{
				id: 'cross.typeset-selection',
				name: '排版选中的内容：只把排版规则作用在选区上（笔记其余部分不动）',
				spec: null,
				status: 'done',
				switchKeys: ['imageMenuTypesetItem'],
				impl: { file: 'src/tasks.ts', symbols: ['ImageTasks'] },
				tests: ['test/commands.test.ts', 'test/image-menu.test.ts'],
				note: '整篇排版必须回答"一条消息的正文到哪儿结束"，而这在"作者自己的话与消息正文之间没有空行"时无从判断（见 `structure.chat-log`）。这条命令把范围交还给用户：排版与外部图片转换只作用在编辑器选区上（`ImageTasks.typesetSelection`），结果用 `editor.replaceSelection` 写回，**不写盘、不碰笔记其余部分**（撤销一次即可回退）。缩进跟随上下文（选区在列表项 / 引用块里就与那一层对齐，选区自带的缩进按它自己来，上下文不一致时整块顶格）—— 见 `cross.range-indent`。入口：命令 `typeset-selection` + 笔记正文右键菜单「排版选中内容（Note Tidy）」（只在有选区时出现）',
			},
		],
	},
	{
		heading: '代码格式 · 公式',
		rules: [
			{
				id: 'math.latex-only',
				name: '公式和符号都用 latex 语法打（正文数学符号自动包 `$…$`）',
				spec: { path: S.code, item: 4 },
				status: 'done',
				switchKeys: ['textMathWrapSymbols'],
				impl: {
					file: 'src/text/math-wrap.ts',
					symbols: ['wrapPlainMath', 'mathStretches', 'isMathLike', 'isMathContext', 'hasTightOperator', 'isPrefixOperator', 'renderStretch'],
				},
				tests: ['test/text-math.test.ts', 'test/text-pipeline.test.ts'],
				note: '规范只写了"用 latex 语法打"；判定规则（数学语境词、量词、变量表、专有名词与缩写排除、运算符必须留空格）是实现补充，见模块头注释。运算符一条按数学符号 1「运算符号和状态符号前后都要加空格（如果不是数学语境就不加，比如快捷键 ctrl+c）」：**只处理写成规范形态的算式** —— 二元运算符两侧各留一格才包（`x = 0`、`x - 1`、`a + b`），紧贴的一律不支持（`x=0`、`a+b+c`、`5/10mm`、`A-7`、`F-22`、`cd /d`、`x -1`），因为那可能是作者故意写的编号 / 连字符 / 命令，或他就是在正文里省了空格 —— 排版不猜。正负号是修饰符号（数学符号 3：前后没有空格），`x = -1`、`f(-1)` 不在此列（与公式排版的 math.unary 同一个判断）',
			},
			{
				id: 'math.space-equals-render',
				name: '代码里的空格 = 公式渲染出来的空格（只在 `\\\\` 处换行）',
				spec: { path: S.code, item: 3 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: { file: 'src/text/latex.ts', symbols: ['tokenize', 'separator', 'renderTokens'] },
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.brace',
				name: '拼接会删掉命令名时补花括号（`\\delta x` → `\\delta{x}`）',
				spec: { path: S.code, item: 3 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: { file: 'src/text/latex.ts', symbols: ['needsBrace'] },
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.indent',
				name: '公式代码不额外缩进；续行缩进 = 首行缩进 + 1 个 tab',
				spec: { path: S.formulaCode, item: 1 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: {
					file: 'src/text/latex.ts',
					symbols: ['leadingWhitespace', 'formatDisplayBlocks'],
				},
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.big-operator',
				name: '大型运算符（`\\begin{}` / `\\end{}`）连环境名当一个整体，前后不加空格',
				spec: { path: S.formulaCode, item: 2 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: { file: 'src/text/latex.ts', symbols: ['tokenize', 'separator'] },
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.unary',
				name: '正负号等修饰符号前后没有空格（一元 / 二元按上下文判断）',
				spec: { path: S.mathSymbol, item: 3 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: { file: 'src/text/latex.ts', symbols: ['isUnary', 'SIGN_CHARS'] },
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.relation-gap',
				name: '公式里运算符号 / 关系符号前后加空格，列举逗号后加空格',
				spec: { path: S.mathSymbol, item: 1 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: { file: 'src/text/latex.ts', symbols: ['separator', 'RELATION_COMMANDS'] },
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.math-mode-text',
				name: '公式里裸写的中文包进 `\\text{…}`',
				spec: { path: S.code, item: 4 },
				status: 'done',
				switchKeys: ['mathLayout'],
				impl: { file: 'src/text/latex.ts', symbols: ['wrapMathText', 'FULL_WIDTH_RE'] },
				tests: ['test/latex-layout.test.ts'],
			},
			{
				id: 'math.derivative-space',
				name: '微分算子前加薄空格（`f(x)\\, dr`）',
				spec: { path: S.mathSymbol, item: 3 },
				status: 'spec-only',
				switchKeys: [],
				impl: { file: 'src/text/latex.ts', symbols: ['SINGLE_SPACING_COMMANDS'] },
				tests: ['test/latex-layout.test.ts'],
				note: '代码只保留作者自己写好的 `\\,`（当普通间距命令处理），**不自动补**：微分算子是写法问题，排版不该替作者补他没写的内容（2026-09 明确决定，别再"补全"）。规范重排后「数学符号」只剩三条，这条从原来的第 5 条挪到第 3 条',
			},
		],
	},
	{
		heading: '横切机制',
		rules: [
			{
				id: 'cross.protect-lines',
				name: '整行保护区：frontmatter、围栏 / 缩进代码块、GFM 表格',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/text/line-scan.ts',
					symbols: ['markProtectedLines', 'markIndentedCodeLines', 'markTableLines', 'inlineCodeRanges'],
				},
				tests: ['test/spacing.test.ts', 'test/tags.test.ts', 'test/block-sort.test.ts', 'test/latex-layout.test.ts'],
				note: '规范里没写，但改坏代码块是排版类功能最大的风险。表格行是"对齐用空格"的家：空格排版与列表序号整行跳过；公式排版按**单元格**处理 —— 一对 `$` 跨过单元格分隔符 `|` 就不支持（作者少打一个 `$` 时，配出来的"公式"会把填充空格压掉、整行对齐散掉），同一个单元格里的 `$…$` 照常排版',
			},
			{
				id: 'cross.protect-inline',
				name: '行内保护区：行内代码、双链与链接、链接与地址（URL / 邮箱 / 裸域名 / 主机端口）、HTML 标签与实体、注释、标签',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/text/inline-scan.ts',
					symbols: [
						'collectMaskedRanges', 'isSpaceChar',
						'SLASH_SCHEME_RE', 'OPAQUE_SCHEME_RE', 'EMAIL_RE', 'HOST_RE', 'HOST_PORT_RE', 'HTML_ENTITY_RE',
					],
				},
				tests: ['test/spacing.test.ts', 'test/text-math.test.ts'],
				note: '链接与地址整段当一个"英文单词"，里面一个字符都不动。以前只处理 `http(s)://` `file://` `obsidian://` 三种写法，于是**磁力链接**（`magnet:?xt=urn:btih:…`，没有 `//`）被当成正文排版：`magnet:? xt=urn: btih:`、`&` 两边各补一格、百分号里的 `10bit` 被"数字 ↔ 单位"拆成 `10 bit` —— 2026-09 全库实测报告的 bug。同一条问题一起收进来：`ed2k://|file|…`（scheme 不在白名单）、`data:` / `mailto:` / `tel:`（没有 `//`）、裸域名 `www.example.com/x?y=1`、`localhost:8080`、文件名 `main.ts`（旧版会排成 `main. ts`）、HTML 实体 `&nbsp;`（分号被换成 `；`）',
			},
			{
				id: 'cross.math-recognition',
				name: '`$$…$$` 区块与行内 `$…$` 的识别与配对',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/text/inline-scan.ts',
					symbols: ['readInlineMath', 'dollarPositions', 'dollarMarks', 'mathRanges', 'mathOpaqueLines'],
				},
				tests: ['test/spacing.test.ts', 'test/text-math.test.ts', 'test/tags.test.ts'],
				note: '识别与配对**只有这一份实现**（2026-09 收敛）：行内 `$…$` 用 readInlineMath、`$$` 位置用 dollarPositions、按行配对用 mathRanges，行级消费者（标签排版、板块排序）问"这行能不能碰"就用 mathOpaqueLines。以前散着 6 份（还有 line-scan.markMathLines 与 latex.ts 的 collectMarks / findInlineMathEnd），其中两套配对算法对"一行内成对 `$$…$$`"给出不同答案 —— 标签排版当整行保护区、空格排版当整行可排版，于是含公式行上的标签不归位。现在两种问法同源：跨行区块的行与起止行整行跳过，一行内成对的行照常排版',
			},
			{
				id: 'cross.pipeline',
				name: '流水线顺序与不动点迭代：每步幂等，只在真正变化时写盘',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/text/pipeline.ts', symbols: ['formatNoteText'] },
				tests: ['test/text-pipeline.test.ts'],
				note: '顺序理由写在 pipeline.ts 头部；整条链迭代到不动点（最多 5 轮），因为后面的步骤会改动前面步骤看过的文本',
			},
			{
				id: 'cross.range-indent',
				name: '一段内容的上下文缩进与接缝：按光标处的缩进对齐整块',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: {
					file: 'src/text/context-indent.ts',
					symbols: ['resolveRangeIndent', 'continuationPrefix', 'commonIndent', 'dedentBy', 'placeBlockAt', 'shiftBlockTo', 'applyIndentPrefix', 'keepEdgeNewlines'],
				},
				tests: ['test/context-indent.test.ts'],
				note: '只作用于**一段内容**的三条路（粘贴自动修复、`ImageTasks.alignPastedRange`、`cross.typeset-selection`）：排版流水线只看到交给它的文字，不知道这段文字位于笔记的哪一层，于是有两个问题（2026-09 用户报告的）。① **缩进与上下文不一致**：在列表项里按回车（编辑器自动缩进 2 格）后粘贴，第一行位于光标所在列、后面几行却从第 0 列开始；② **接缝多出空行**：聊天记录排版总会给结果补一个收尾换行，写回编辑器与后面的内容一拼就凭空多一个空行。做法：取起点那一行的"续行前缀"（行首空白与 `>` 链，`>` 一律归一成 `> `）当整块的前缀，逐行加（空行不加）。**缩进按光标所在层计算**：光标缩进多少，排完就是多少 —— 不去看上下相邻行（"上下都顶格所以你不许缩进"这种判断 2026-09 加过又撤掉：用户把光标放在哪一列是明确的意思，拿别的行否掉它只会让结果莫名其妙）。**顺序是先去掉后加上**：排版前先用 `dedentBy` 把这一段原本那一层缩进去掉，排完版再用 `applyIndentPrefix` 加前缀 —— 反过来"排完版再去掉"会连流水线自己写出来的缩进一起去掉，最典型的是光标缩进与「消息正文缩进」用同一个字符（都用 tab）时把正文那一格删掉（用户实测：1 层缩进粘贴后还是 1 层、0 层却成了 1 层）。两个"落块"函数的分工：`placeBlockAt` 去掉**各行共有的那一层**（聊天记录排版的结果是齐整的，那层就是正文缩进，于是并入光标那一层），`shiftBlockTo` 去掉**首行那一整截前缀**（空白 + `>` 链；粘粘贴后的这一段首行在光标那一列、其余行顶格，共有缩进是空串，用前者一个字符都不会去掉、首行反而加出两层 —— 见 `cross.auto-fix-paste`）。**2026-11 的 bug 就出在这一截**：只去空白的话，在 `> ` 引用里粘贴时 `>` 会留在首行、外面又加一层 —— 单段变 `> > `，多段只有第一段变 `> > `（续行本来顶格、加一层正好），两级引用翻成 `> > > > `；现在去掉的是"行首到第一个正文之前"的整截（`leadingContinuationPrefix`），单段直接判成不用改、多段每段只留一层。前缀前面已经有正文或列表符号时给不出参照，该范围保持顶格（不猜"该不该另起一行"，免得拆坏用户自己写的行）。选区自带缩进（缩进就在选区里）时按它自己那一层，不再照光标位置重算。接缝由 `keepEdgeNewlines` 还原：这一段原本首尾有几个换行，排完还是几个',
			},
			{
				id: 'cross.debug-log',
				name: '调试模式：开启后把粘贴与写回的诊断步骤写到系统临时目录的日志文件',
				spec: null,
				status: 'done',
				switchKeys: ['debugLogEnabled'],
				impl: {
					file: 'src/debug-log.ts',
					symbols: ['debugTrace', 'configureDebugLog', 'debugLogPath'],
				},
				tests: ['test/debug-log.test.ts'],
				note: '设置「菜单与交互 → 调试 → 调试日志」（`debugLogEnabled`，默认关闭）。开启后 `debugTrace` 把粘贴与写回链路的关键步骤（`handlePaste`、`pasteFromClipboard.*`、`editorChange`、`pasteImages.*`、`writeRange.*`、`fixPastedRange.*`、`typeset.*`）追加写到系统临时目录的 `note-tidy-debug-<库名>.log`（`debugLogPath`，库名里不能做文件名的字符换成下划线；多个库同时开启也不会混写）；关闭时不产生任何磁盘写入。每次开启后的第一条日志会清空上次会话的旧内容（`sessionActive`）。`main.ts` 在 `onload` 时 `configureDebugLog({ enabled: () => settings.debugLogEnabled === true, logPath })`，开关实时生效、不阻塞加载。排查完粘贴/写回问题后关闭开关即可',
			},
			{
				id: 'cross.batch',
				name: '批量外壳：互斥锁 + 通知屏蔽 + 状态栏进度，单篇失败不拖垮整批',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/batch.ts', symbols: ['BatchRunner'] },
				tests: ['test/commands.test.ts'],
			},
			{
				id: 'cross.auto-fix-paste',
				name: '粘贴后自动处理刚粘进来的范围：导入外部图片 / 排版 / 套用默认尺寸三项，各自受对应开关控制（默认全开）',
				spec: null,
				status: 'done',
				switchKeys: ['autoFixChatLogOnPaste', 'autoTransferImagesOnPaste', 'autoSetImageSizeOnPaste'],
				impl: {
					file: 'src/ui/paste-watch.ts',
					symbols: [
						'registerPasteAutoFix', 'PasteFixScheduler', 'PASTE_FALLBACK_MS',
						'PasteSizeWatcher', 'PASTE_SIZE_IDLE_MS', 'PASTE_SIZE_MAX_MS',
					],
				},
				tests: ['test/paste-watch.test.ts', 'test/paste-fix.test.ts', 'test/chat-log.test.ts', 'test/context-indent.test.ts', 'test/image-transfer.test.ts'],
				note: '跟随官方的 `editor-paste` 事件：只记录粘贴位置，**不阻止这次粘贴**（不像「接管 Ctrl+C」那样抢按键）。`editor-paste` 派发时粘贴的内容还没写入文档（Obsidian 的剪贴板管理器只发这个事件，插入是 CodeMirror 内置处理器随后做的），所以那时只登记 `{编辑器, 笔记, 粘贴起点}`；内容一写入编辑器（`editor-change`）就把从粘贴起点到光标处的范围交给 `ImageTasks.fixPastedRange`，由它按 `pasteFixPlanFrom` 做**三项处理**，每一项按对应开关执行，合并在**同一次写回**里（不写盘、撤销一次一起回退、笔记其余部分一个字符都不动）：① **导入外部图片**（`autoTransferImagesOnPaste`）：粘贴范围内的 `![说明](file:///D:\\图.png)` 这类外部路径图片复制进附件夹、换成 `![[新名字]]`（按「格式转换」的目标格式转码）；Obsidian 转 Markdown 后留下的 `![说明](data:image/webp;base64,…)` 也按同一条路导入（见 `image.transfer`），**与像不像聊天记录无关** —— 单条 QQ 消息（"两张图 + 一段话"）本来就没有时间戳头部，图片照样要导入仓库（2026-09 用户："本来就应该放进仓库，转换图片本来就是智能排版的功能"，于是把智能排版与智能转换图片**解耦**成两个开关）；② **排版**（`autoFixChatLogOnPaste`）：`looksLikeChatLog` 识别得出就整段排（流水线 + 缩进跟随光标），识别不出就**一个字的正文都不改**、只把整块缩进对齐到光标那一层（`shiftBlockTo`：编辑器粘贴只把第一行放在光标那一列、其余行从第 0 列开始 —— 2026-09 用户报告的"最后一句话没有正确缩进"就是该范围没有对齐；首行前面那截前缀要**整截**去掉，引用里那截是 `> `，漏掉就会叠成 `> > `，见 `cross.range-indent`）；③ **套用默认尺寸**（`autoSetImageSizeOnPaste` → `pastedImageSizeOptions`，见 `image.paste-size`）。判定 `looksLikeChatLog` 现在**分两档**：带日期的"用户名 + 时间戳"头部**一条就够**（QQ 复制单条消息就是这种头部，2026-09 用户要的"单条消息也算聊天记录"），只有时分秒的头部要"独占行尾 + 下面还有正文"才算一条（`会议 14:30:25 开始` 这种正文里提一句时间的仍然不算），其余形状还是两条才动手。首尾换行数保持粘贴前的内容、缩进按光标那一层算，见 `cross.range-indent`；这样就不必猜"一条消息的正文到哪儿结束"（见 `structure.chat-log` 的取舍说明）。等待表见 `PasteFixScheduler`：按笔记路径记、一篇只留最后一笔、取出之后才回调（我们自己的 `replaceRange` 也会触发 `editor-change`，不摘就会自己触发自己），编辑器迟迟没变化时由 `PASTE_FALLBACK_MS` 把这条等待记录丢掉（宁可不动手，也绝不去动整篇），插件卸载时清空。**同一条 `editor-paste` / `editor-change` 事件线上还有粘贴图片套用默认尺寸这一项**（`PasteSizeWatcher`，见 `image.paste-size`）：两项共用"从粘贴起点到光标"这个范围判定；本插件接管的粘贴在一次里完成三项处理，其他插件已接管的粘贴（`defaultPrevented`）不改正文，只由尺寸处理按等待表继续',
			},
			{
				id: 'cross.startup-load',
				name: '加载阶段只做同步装配：设置在后台读回，剪贴板预热排到工作区就绪之后',
				spec: null,
				status: 'done',
				switchKeys: [],
				impl: { file: 'src/main.ts', symbols: ['ImageTransferPlugin'] },
				tests: ['test/plugin-load.test.ts', 'test/image-clipboard.test.ts'],
				note: 'Obsidian 的插件管理器按插件计加载时间：`loadPlugin`（读 main.js → 求值 → `onload` → `loadCSS`）超过 3 秒就在启动画面提示「插件 "{{plugin}}" 加载时间过长」并给出禁用按钮（2026-12 用户报告的提示来自这一段）。加载窗口里**属于插件自己的只有 `onload`**，它只做同步装配：① **设置先在内存里用默认值**（`settings` 字段初始化就是 `DEFAULT_SETTINGS`），`loadSettings()` 在后台读 `data.json`，读回后合并进同一份对象并刷一次左侧栏图标与状态栏选区计数；磁盘读取受杀毒软件、同步盘、线程池排队影响，可能卡到秒级，读失败时保留默认值、加载照常结束；`saveSettings()` 先等这次读取结束再写盘，写入的是读回来的设置；② **剪贴板预热排到工作区就绪之后**（`scheduleClipboardPrewarm`，延迟 `PREWARM_DELAY_MS` = 2 秒）：预热要拉起 powershell.exe，进程创建与脚本判定的耗时不受插件控制，放在加载阶段会直接拖长这个窗口（见 `image.copy-to-clipboard`）；插件卸载时撤掉尚未到点的定时器。默认值只影响设置读回之前的那几毫秒：各入口都通过 `() => this.settings` 现取',
			},
		],
	},
];

/** 平面化：所有规则（测试与文档都按这个顺序） */
export const ALL_RULES: RuleRecord[] = RULE_SECTIONS.flatMap(section => section.rules);

/** 生成 `docs/reference_docs/规则登记表.md` 的内容（纯函数，测试与生成器共用一份） */
export function renderRuleRegistryDoc(): string {
	const lines: string[] = [
		'# 规则登记表',
		'',
		'> 本文件由 `src/rule-registry.ts` 生成，**请勿手改**。',
		'>',
		'> 重新生成：`node test/run-tests.mjs --update-rules-doc`（`npm test` 会核对它与表是否一致）。',
		'>',
		'> 规范出处指 vault 里的 `data/data note/data note.md`；改规范或改实现时，先改 `src/rule-registry.ts`，再重新生成这份文档。',
		'',
		'状态：`done` 有实现且与规范一致 · `partial` 实现了但有已知偏差 · `spec-only` 规范里有、代码里没有。',
		'',
	];

	for (const section of RULE_SECTIONS) {
		lines.push(`## ${section.heading}`, '');
		lines.push('| ID | 规则 | 规范出处 | 状态 | 开关 | 实现 | 测试 |');
		lines.push('| --- | --- | --- | --- | --- | --- | --- |');
		for (const rule of section.rules) {
			const spec = rule.spec ? `${rule.spec.path} · 第 ${rule.spec.item} 条` : '—';
			const impl = `\`${rule.impl.file}\`<br>${rule.impl.symbols.map(symbol => `\`${symbol}\``).join(' ')}`;
			const tests = rule.tests.length > 0 ? rule.tests.map(test => `\`${test}\``).join('<br>') : '—';
			lines.push(`| \`${rule.id}\` | ${rule.name} | ${spec} | ${rule.status} | ${rule.switchKeys.length > 0 ? rule.switchKeys.map(key => `\`${key}\``).join(' ') : '—'} | ${impl} | ${tests} |`);
		}
		lines.push('');

		const noted = section.rules.filter(rule => rule.note);
		if (noted.length > 0) {
			lines.push('备注：', '');
			for (const rule of noted) {
				lines.push(`- \`${rule.id}\`：${rule.note}`);
			}
			lines.push('');
		}
	}

	return lines.join('\n');
}
