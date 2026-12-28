import type { ConvertPlan } from './convert';

/**
 * 图片优化标记：把「这张图按哪套设置优化过」写进图片容器自己的元数据。
 *
 * ## 不能只看扩展名的原因
 *
 * 此前判断"优化过没有"看的是扩展名（是不是 webp）。这个判据只在目标格式与源格式不同时成立：
 * 目标格式是 WebP 时，粘贴进来的 webp 图片会被当成已优化而跳过；
 * 目标格式选 PNG（pngquant）时扩展名始终是 `.png`，每次整理都会把所有 PNG 再压一遍，
 * 重复压缩使图片逐代失真（2026-12 用户报告的重复压缩风险）。
 *
 * 标记写在文件字节里，改名、移动或复制到其他电脑后仍然存在。相同设置下再次遇到同一张图，
 * 读到一致的标记就跳过；只有设置变化（格式或质量不同）的图片才重新处理。
 *
 * ## 三种容器的写入位置
 *
 * - **PNG**：`tEXt` 块（关键字 `NoteTidy`），放在 `IEND` 之前；
 * - **JPEG**：注释段 `COM`（`0xFFFE`），放在 `SOI` 之后；
 * - **WebP**：RIFF 容器末尾追加自定义块 `NTID`，同时更新 RIFF 头里的大小字段。
 *
 * 三种都是标准允许的元数据位置，图片解码器会跳过不认识的块。容器解析失败（截断、
 * 结构不合法）时返回 `null`，调用方按"未写入标记"处理，原图字节保持不变。
 *
 * 标记格式：`note-tidy:v{版本}:{格式}:{质量}`（例如 `note-tidy:v1:WEBP:75`）。
 * 版本号用于以后区分语义不同的旧标记；`PNGQUANT` 的质量段使用 pngquant 的
 * `min-max` 质量档（`65-80`），其余格式使用 `convertQuality`。
 */

const MARKER_PREFIX = 'note-tidy:';
const MARKER_VERSION = 1;
const PNG_MARKER_KEYWORD = 'NoteTidy';
const WEBP_MARKER_CHUNK = 'NTID';
const DEFAULT_PNGQUANT_QUALITY = '65-80';

/** 这张图按当前计划优化过时写进文件的标记文本 */
export function optimizationStamp(plan: ConvertPlan): string {
	const quality = plan.format === 'PNGQUANT'
		? ((plan.pngquant?.quality ?? '').trim() || DEFAULT_PNGQUANT_QUALITY)
		: String(plan.quality);
	return `${MARKER_PREFIX}v${MARKER_VERSION}:${plan.format}:${quality}`;
}

/** 文件里的标记是否就是当前计划写的 */
export function isOptimizedFor(bytes: ArrayBuffer, plan: ConvertPlan): boolean {
	return readOptimizationMarker(bytes) === optimizationStamp(plan);
}

// ------------------------------------------------------------------ 字节小工具

function asciiBytes(text: string): Uint8Array {
	const out = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
	return out;
}

function bytesAscii(bytes: Uint8Array, start: number, end: number): string {
	let out = '';
	for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i] ?? 0);
	return out;
}

function startsWithAscii(bytes: Uint8Array, start: number, end: number, text: string): boolean {
	if (end - start < text.length) return false;
	for (let i = 0; i < text.length; i++) {
		if ((bytes[start + i] ?? 0) !== (text.charCodeAt(i) & 0xff)) return false;
	}
	return true;
}

function concatBytes(parts: Uint8Array[], total?: number): Uint8Array {
	const length = total ?? parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function readU32BE(bytes: Uint8Array, offset: number): number | null {
	if (offset + 4 > bytes.length) return null;
	return ((bytes[offset] ?? 0) * 0x1000000)
		+ (((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0));
}

function readU32LE(bytes: Uint8Array, offset: number): number | null {
	if (offset + 4 > bytes.length) return null;
	return ((bytes[offset] ?? 0)
		| ((bytes[offset + 1] ?? 0) << 8)
		| ((bytes[offset + 2] ?? 0) << 16)
		| ((bytes[offset + 3] ?? 0) << 24)) >>> 0;
}

function readU16BE(bytes: Uint8Array, offset: number): number | null {
	if (offset + 2 > bytes.length) return null;
	return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function writeU32BE(out: Uint8Array, offset: number, value: number): void {
	out[offset] = (value >>> 24) & 0xff;
	out[offset + 1] = (value >>> 16) & 0xff;
	out[offset + 2] = (value >>> 8) & 0xff;
	out[offset + 3] = value & 0xff;
}

function writeU32LE(out: Uint8Array, offset: number, value: number): void {
	out[offset] = value & 0xff;
	out[offset + 1] = (value >>> 8) & 0xff;
	out[offset + 2] = (value >>> 16) & 0xff;
	out[offset + 3] = (value >>> 24) & 0xff;
}

/** PNG 块用的 CRC32（IEEE 802.3 多项式；只计算新写入的标记块，约几十字节） */
function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		crc ^= bytes[i] ?? 0;
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc & 1) !== 0 ? ((crc >>> 1) ^ 0xedb88320) : (crc >>> 1);
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function detectContainer(bytes: Uint8Array): 'PNG' | 'JPEG' | 'WEBP' | null {
	if (bytes.length >= 8
		&& bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
		&& bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
		return 'PNG';
	}
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return 'JPEG';
	}
	if (bytes.length >= 12
		&& bytesAscii(bytes, 0, 4) === 'RIFF' && bytesAscii(bytes, 8, 12) === 'WEBP') {
		return 'WEBP';
	}
	return null;
}

// ------------------------------------------------------------------ PNG

interface PngChunkLayout {
	type: string;
	start: number;
	dataStart: number;
	dataEnd: number;
	end: number;
}

/** 按 PNG 块结构切开；没有 IEND 或长度越界时返回 null */
function parsePngLayout(bytes: Uint8Array): { chunks: PngChunkLayout[]; endOffset: number } | null {
	if (bytes.length < 8) return null;
	let offset = 8;
	const chunks: PngChunkLayout[] = [];
	while (offset + 12 <= bytes.length) {
		const length = readU32BE(bytes, offset);
		if (length === null || length > 0x7fffffff) return null;
		const typeStart = offset + 4;
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		const end = dataEnd + 4;
		if (end > bytes.length) return null;
		const type = bytesAscii(bytes, typeStart, typeStart + 4);
		chunks.push({ type, start: offset, dataStart, dataEnd, end });
		offset = end;
		if (type === 'IEND') return { chunks, endOffset: end };
	}
	return null;
}

function isOurPngTextChunk(bytes: Uint8Array, chunk: PngChunkLayout): boolean {
	if (chunk.type !== 'tEXt') return false;
	const keyword = asciiBytes(PNG_MARKER_KEYWORD);
	if (chunk.dataEnd - chunk.dataStart <= keyword.length) return false;
	for (let i = 0; i < keyword.length; i++) {
		if ((bytes[chunk.dataStart + i] ?? 0) !== (keyword[i] ?? 0)) return false;
	}
	return (bytes[chunk.dataStart + keyword.length] ?? 0) === 0;
}

function buildPngTextChunk(stamp: string): Uint8Array {
	const keyword = asciiBytes(PNG_MARKER_KEYWORD);
	const marker = asciiBytes(stamp);
	const data = new Uint8Array(keyword.length + 1 + marker.length);
	data.set(keyword, 0);
	data[keyword.length] = 0;
	data.set(marker, keyword.length + 1);
	const type = asciiBytes('tEXt');
	const crcInput = new Uint8Array(type.length + data.length);
	crcInput.set(type, 0);
	crcInput.set(data, type.length);
	const out = new Uint8Array(4 + 4 + data.length + 4);
	writeU32BE(out, 0, data.length);
	out.set(type, 4);
	out.set(data, 8);
	writeU32BE(out, 8 + data.length, crc32(crcInput));
	return out;
}

function readPngMarker(bytes: Uint8Array): string | null {
	const layout = parsePngLayout(bytes);
	if (!layout) return null;
	let found: string | null = null;
	const keyword = asciiBytes(PNG_MARKER_KEYWORD);
	for (const chunk of layout.chunks) {
		if (!isOurPngTextChunk(bytes, chunk)) continue;
		const textStart = chunk.dataStart + keyword.length + 1;
		const text = bytesAscii(bytes, textStart, chunk.dataEnd);
		if (text.startsWith(MARKER_PREFIX)) found = text;
	}
	return found;
}

function writePngMarker(bytes: Uint8Array, stamp: string): Uint8Array | null {
	const layout = parsePngLayout(bytes);
	if (!layout) return null;
	const parts: Uint8Array[] = [bytes.slice(0, 8)];
	for (const chunk of layout.chunks) {
		if (isOurPngTextChunk(bytes, chunk)) continue;
		if (chunk.type === 'IEND') parts.push(buildPngTextChunk(stamp));
		parts.push(bytes.slice(chunk.start, chunk.end));
	}
	if (layout.endOffset < bytes.length) parts.push(bytes.slice(layout.endOffset));
	return concatBytes(parts);
}

// ------------------------------------------------------------------ JPEG

interface JpegSegment {
	marker: number;
	start: number;
	payloadStart: number;
	payloadEnd: number;
	end: number;
}

/**
 * 按 JPEG 标记段切开到 SOS / EOI 为止（熵编码数据不再解析）。
 *
 * 返回的 `headerEnd` 是 SOS / EOI 标记的起点；那之后的字节原样复制，不参与解析。
 */
function parseJpegLayout(bytes: Uint8Array): { segments: JpegSegment[]; headerEnd: number } | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	const segments: JpegSegment[] = [];
	let offset = 2;
	while (offset < bytes.length) {
		if (bytes[offset] !== 0xff) return null;
		const markerStart = offset;
		while (offset < bytes.length && bytes[offset] === 0xff) offset++;
		if (offset >= bytes.length) return null;
		const marker = bytes[offset] ?? 0;
		offset++;
		if (marker === 0xd9) {
			return { segments, headerEnd: markerStart };
		}
		if (marker === 0xda) {
			// SOS 自己也有长度字段；截断在长度字段之前按坏容器处理
			const length = readU16BE(bytes, offset);
			if (length === null || length < 2 || offset + length > bytes.length) return null;
			return { segments, headerEnd: markerStart };
		}
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xd8) {
			segments.push({ marker, start: markerStart, payloadStart: offset, payloadEnd: offset, end: offset });
			continue;
		}
		const length = readU16BE(bytes, offset);
		if (length === null || length < 2) return null;
		const end = offset + length;
		if (end > bytes.length) return null;
		segments.push({ marker, start: markerStart, payloadStart: offset + 2, payloadEnd: end, end });
		offset = end;
	}
	return null;
}

function isOurJpegCom(bytes: Uint8Array, segment: JpegSegment): boolean {
	return segment.marker === 0xfe
		&& startsWithAscii(bytes, segment.payloadStart, segment.payloadEnd, MARKER_PREFIX);
}

function readJpegMarker(bytes: Uint8Array): string | null {
	const layout = parseJpegLayout(bytes);
	if (!layout) return null;
	let found: string | null = null;
	for (const segment of layout.segments) {
		if (!isOurJpegCom(bytes, segment)) continue;
		const text = bytesAscii(bytes, segment.payloadStart, segment.payloadEnd);
		if (text.startsWith(MARKER_PREFIX)) found = text;
	}
	return found;
}

function buildJpegCom(stamp: string): Uint8Array | null {
	const payload = asciiBytes(stamp);
	if (payload.length + 2 > 0xffff) return null;
	const out = new Uint8Array(4 + payload.length);
	out[0] = 0xff;
	out[1] = 0xfe;
	out[2] = ((payload.length + 2) >>> 8) & 0xff;
	out[3] = (payload.length + 2) & 0xff;
	out.set(payload, 4);
	return out;
}

function writeJpegMarker(bytes: Uint8Array, stamp: string): Uint8Array | null {
	const layout = parseJpegLayout(bytes);
	if (!layout) return null;
	const com = buildJpegCom(stamp);
	if (!com) return null;
	const parts: Uint8Array[] = [bytes.slice(0, 2), com];
	for (const segment of layout.segments) {
		if (isOurJpegCom(bytes, segment)) continue;
		parts.push(bytes.slice(segment.start, segment.end));
	}
	parts.push(bytes.slice(layout.headerEnd));
	return concatBytes(parts);
}

// ------------------------------------------------------------------ WebP

interface RiffChunk {
	fourcc: string;
	start: number;
	end: number;
	dataStart: number;
	dataEnd: number;
}

/** 按 RIFF 块结构切开；RIFF 大小字段与实际字节对不上时返回 null */
function parseWebpLayout(bytes: Uint8Array): { chunks: RiffChunk[]; riffEnd: number } | null {
	if (bytes.length < 12 || bytesAscii(bytes, 0, 4) !== 'RIFF' || bytesAscii(bytes, 8, 12) !== 'WEBP') {
		return null;
	}
	const declared = readU32LE(bytes, 4);
	if (declared === null || declared < 4) return null;
	const riffEnd = 8 + declared;
	if (riffEnd > bytes.length || riffEnd < 12) return null;
	const chunks: RiffChunk[] = [];
	let offset = 12;
	while (offset + 8 <= riffEnd) {
		const fourcc = bytesAscii(bytes, offset, offset + 4);
		const size = readU32LE(bytes, offset + 4);
		if (size === null || size > 0x7fffffff) return null;
		const dataStart = offset + 8;
		const dataEnd = dataStart + size;
		if (dataEnd > riffEnd) return null;
		const end = dataEnd + (size % 2);
		if (end > riffEnd) return null;
		chunks.push({ fourcc, start: offset, end, dataStart, dataEnd });
		offset = end;
	}
	if (offset !== riffEnd) return null;
	return { chunks, riffEnd };
}

function buildRiffChunk(fourcc: string, payload: Uint8Array): Uint8Array {
	const pad = payload.length % 2 === 1 ? 1 : 0;
	const out = new Uint8Array(8 + payload.length + pad);
	out.set(asciiBytes(fourcc), 0);
	writeU32LE(out, 4, payload.length);
	out.set(payload, 8);
	return out;
}

function readWebpMarker(bytes: Uint8Array): string | null {
	const layout = parseWebpLayout(bytes);
	if (!layout) return null;
	let found: string | null = null;
	for (const chunk of layout.chunks) {
		if (chunk.fourcc !== WEBP_MARKER_CHUNK) continue;
		const text = bytesAscii(bytes, chunk.dataStart, chunk.dataEnd);
		if (text.startsWith(MARKER_PREFIX)) found = text;
	}
	return found;
}

function writeWebpMarker(bytes: Uint8Array, stamp: string): Uint8Array | null {
	const layout = parseWebpLayout(bytes);
	if (!layout) return null;
	const parts: Uint8Array[] = [];
	for (const chunk of layout.chunks) {
		if (chunk.fourcc === WEBP_MARKER_CHUNK) continue;
		parts.push(bytes.slice(chunk.start, chunk.end));
	}
	parts.push(buildRiffChunk(WEBP_MARKER_CHUNK, asciiBytes(stamp)));
	const body = concatBytes(parts);
	const out = new Uint8Array(12 + body.length);
	out.set(asciiBytes('RIFF'), 0);
	writeU32LE(out, 4, 4 + body.length);
	out.set(asciiBytes('WEBP'), 8);
	out.set(body, 12);
	return out;
}

// ------------------------------------------------------------------ 对外入口

/** 读图片里的优化标记；不是我们写的、容器解析不了、没有标记时返回 `null` */
export function readOptimizationMarker(bytes: ArrayBuffer): string | null {
	const view = new Uint8Array(bytes);
	switch (detectContainer(view)) {
		case 'PNG': return readPngMarker(view);
		case 'JPEG': return readJpegMarker(view);
		case 'WEBP': return readWebpMarker(view);
		default: return null;
	}
}

/**
 * 把优化标记写进图片（已有旧标记就替换）；容器解析不了时返回 `null`。
 *
 * 返回的是新的字节数组，不改动传入的 `bytes`。图片像素数据原样保留。
 */
export function writeOptimizationMarker(bytes: ArrayBuffer, stamp: string): ArrayBuffer | null {
	const view = new Uint8Array(bytes);
	let written: Uint8Array | null = null;
	switch (detectContainer(view)) {
		case 'PNG': written = writePngMarker(view, stamp); break;
		case 'JPEG': written = writeJpegMarker(view, stamp); break;
		case 'WEBP': written = writeWebpMarker(view, stamp); break;
		default: return null;
	}
	if (!written) return null;
	return written.buffer;
}

/**
 * 这张图片是不是动画 WebP。
 *
 * 同一格式重压（WebP → WebP）时浏览器 canvas 只绘制第一帧；与 `.gif` 一样，
 * 必须在编码前排除，否则动画会变成单帧静图且无法恢复。
 * 判据是 `ANIM` / `ANMF` 块，或 `VP8X` 的动画标志位。
 */
export function isAnimatedWebp(bytes: ArrayBuffer): boolean {
	const view = new Uint8Array(bytes);
	if (view.length < 12 || bytesAscii(view, 0, 4) !== 'RIFF' || bytesAscii(view, 8, 12) !== 'WEBP') {
		return false;
	}
	const layout = parseWebpLayout(view);
	if (!layout) return false;
	for (const chunk of layout.chunks) {
		if (chunk.fourcc === 'ANIM' || chunk.fourcc === 'ANMF') return true;
		if (chunk.fourcc === 'VP8X' && chunk.dataStart < chunk.dataEnd
			&& (((view[chunk.dataStart] ?? 0) & 0x02) !== 0)) {
			return true;
		}
	}
	return false;
}
