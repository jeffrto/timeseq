// Moves open stamped tasks from an older daily note into today's. Pure, line-based.
import { isFence, isHeading, parseLine } from './logic';
import type { ParsedLine } from './logic';

export interface CarryCtx {
	isStamp(text: string): boolean;
	headerDate(line: string): string | null;
	// Stamp text with its origin date, e.g. "2026-12-22 09:33:32"; already dated stamps stay as they are
	datedStamp(date: string, time: string): string;
}

export interface Collected {
	carried: string[];
	// Lines of the source note to mark as migrated ("[>]")
	marked: number[];
}

export interface Missing {
	restored: string[];
	// Lines of the source note that still need a link to today
	linkLines: number[];
	tasks: number;
}

const OPEN_RE = /^\[ \]/;
const MIGRATED_RE = /^\[>\]/;
const LINK_RE = /[\t ]*➡️ \[\[([^\]|]+)(?:\|[^\]]*)?\]\][\t ]*$/;

function width(indent: string): number {
	let w = 0;
	for (const c of indent) w += c === '\t' ? 4 : 1;
	return w;
}

function redate(text: string, date: string, ctx: CarryCtx): string {
	const p = parseLine(text, ctx.isStamp);
	if (!p.stamp) return text;
	const at = p.prefixLen + 2;
	return text.slice(0, at) + ctx.datedStamp(date, p.time) + text.slice(at + p.time.length);
}

// "#urgent, buy" -> ["#urgent", "buy"]; empty means no filter
export function parseTerms(filter: string): string[] {
	return filter
		.split(',')
		.map((t) => t.trim().toLowerCase())
		.filter((t) => t !== '');
}

export function matchesAny(text: string, terms: string[]): boolean {
	if (!terms.length) return true;
	const t = text.toLowerCase();
	return terms.some((term) => t.includes(term));
}

// End of the block started at `start`: every more-indented line below it, up to a blank one
function blockEnd(lines: string[], start: number, to: number): number {
	const base = width(/^[\t ]*/.exec(lines[start])?.[0] ?? '');
	let end = start + 1;
	while (end < to) {
		const t = lines[end];
		if (t.trim() === '' || width(t.slice(0, t.length - t.trimStart().length)) <= base) break;
		end++;
	}
	return end;
}

function dedent(text: string, indent: string): string {
	return text.startsWith(indent) ? text.slice(indent.length) : text.trimStart();
}

// Calls onBlock for each stamped line accepted by isHead, skipping the lines of its block
function walkBlocks(
	lines: string[],
	fileDate: string,
	ctx: CarryCtx,
	isHead: (line: ParsedLine, text: string, date: string) => boolean,
	onBlock: (start: number, end: number, indent: string, date: string) => void,
): void {
	let inCode = false;
	let date = fileDate;

	for (let i = 0; i < lines.length; i++) {
		const text = lines[i];
		if (isFence(text)) {
			inCode = !inCode;
			continue;
		}
		if (inCode) continue;
		if (isHeading(text)) {
			date = ctx.headerDate(text) ?? fileDate;
			continue;
		}
		const p = parseLine(text, ctx.isStamp);
		if (!p.stamp || !isHead(p, text, date)) continue;
		const end = blockEnd(lines, i, lines.length);
		onBlock(i, end, p.indent, date);
		i = end - 1;
	}
}

// An open stamped task is carried with every more-indented line below it.
// With terms, only tasks whose own line contains one of them are carried.
export function collectOpen(lines: string[], fileDate: string, ctx: CarryCtx, terms: string[] = []): Collected {
	const carried: string[] = [];
	const marked: number[] = [];
	walkBlocks(
		lines,
		fileDate,
		ctx,
		(p) => OPEN_RE.test(p.checkbox) && matchesAny(p.content, terms),
		(start, end, indent, date) => {
			for (let j = start; j < end; j++) {
				if (OPEN_RE.test(parseLine(lines[j], ctx.isStamp).checkbox)) marked.push(j);
				carried.push(redate(dedent(lines[j], indent), date, ctx));
			}
		},
	);
	return { carried, marked };
}

// "… ➡️ [[dest|name]]" -> "dest"
export function linkTarget(text: string): string | null {
	return LINK_RE.exec(text)?.[1] ?? null;
}

// "- [>] task ➡️ [[dest]]" -> "- [ ] task"
export function unmigrate(text: string, isStamp: (s: string) => boolean): string {
	const p = parseLine(text, isStamp);
	if (!MIGRATED_RE.test(p.checkbox)) return text;
	const at = p.indent.length + p.marker.length;
	return (text.slice(0, at) + '[ ]' + text.slice(at + 3)).replace(LINK_RE, '');
}

// Migrated tasks whose copy is no longer in today's note, with their children.
// `has` tells if a dated stamp is in today's note. Tasks without a link (made before
// links existed) may have gone to any day, so they only count when `unlinked` is set.
export function collectMissing(
	lines: string[],
	fileDate: string,
	ctx: CarryCtx,
	today: string,
	has: (dated: string) => boolean,
	unlinked: boolean,
): Missing {
	const out: Missing = { restored: [], linkLines: [], tasks: 0 };
	const present = (p: ParsedLine, date: string) => p.stamp !== '' && has(ctx.datedStamp(date, p.time));
	const wentToday = (p: ParsedLine, text: string) => {
		if (!MIGRATED_RE.test(p.checkbox)) return false;
		const target = linkTarget(text);
		return target === null ? unlinked : target === today;
	};
	const isHead = (p: ParsedLine, text: string, date: string) => wentToday(p, text) && !present(p, date);

	const restore = (start: number, end: number, indent: string, date: string) => {
		const kept: [number, number][] = [];
		for (let j = start; j < end; j++) {
			const text = lines[j];
			const p = parseLine(text, ctx.isStamp);
			if (present(p, date)) {
				const childEnd = blockEnd(lines, j, end);
				kept.push([j + 1, childEnd]);
				j = childEnd - 1;
				continue;
			}
			const reopen = wentToday(p, text);
			if (reopen || OPEN_RE.test(p.checkbox)) {
				out.tasks++;
				if (linkTarget(text) !== today) out.linkLines.push(j);
			}
			out.restored.push(redate(dedent(reopen ? unmigrate(text, ctx.isStamp) : text, indent), date, ctx));
		}
		// Below a child that is still in today, missing tasks come back on their own
		for (const [from, to] of kept) {
			walkBlocks(lines.slice(from, to), date, ctx, isHead, (s, e, ind, d) => restore(from + s, from + e, ind, d));
		}
	};
	walkBlocks(lines, fileDate, ctx, isHead, restore);
	return out;
}

// Links a line returned in linkLines to today; an open one also becomes migrated
export function linkMigrated(text: string, isStamp: (s: string) => boolean, dest: string): string {
	const p = parseLine(text, isStamp);
	if (OPEN_RE.test(p.checkbox)) return markMigrated(text, isStamp, dest);
	if (!MIGRATED_RE.test(p.checkbox) || linkTarget(text) !== null) return text;
	return `${text.trimEnd()} ➡️ ${dest}`;
}

// "- [ ] task" -> "- [>] task ➡️ [[dest]]"
export function markMigrated(text: string, isStamp: (s: string) => boolean, dest: string): string {
	const p = parseLine(text, isStamp);
	if (!OPEN_RE.test(p.checkbox)) return text;
	const at = p.indent.length + p.marker.length;
	return text.slice(0, at) + '[>]' + text.slice(at + 3).trimEnd() + ` ➡️ ${dest}`;
}

// Appends at the end of today's dated section, or adds the heading at the end of the note.
export function insertCarried(lines: string[], today: string, carried: string[], ctx: CarryCtx): string[] {
	let section = -1;
	let inCode = false;
	lines.forEach((t, n) => {
		if (isFence(t)) inCode = !inCode;
		else if (!inCode && isHeading(t) && ctx.headerDate(t) === today) section = n;
	});

	if (section < 0) {
		const out = [...lines];
		while (out.length && out[out.length - 1].trim() === '') out.pop();
		if (out.length) out.push('');
		out.push(`## [[${today}]]`, ...carried);
		if (lines.length && lines[lines.length - 1] === '') out.push('');
		return out;
	}

	let end = lines.length;
	inCode = false;
	for (let n = section + 1; n < lines.length; n++) {
		const t = lines[n];
		if (isFence(t)) inCode = !inCode;
		else if (!inCode && isHeading(t)) {
			end = n;
			break;
		}
	}
	let at = end;
	while (at > section + 1 && lines[at - 1].trim() === '') at--;
	return [...lines.slice(0, at), ...carried, ...lines.slice(at)];
}
