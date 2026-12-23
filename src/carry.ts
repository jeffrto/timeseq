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
// The last "➡️ [[…]]" of the line; text such as a block id may follow it
const LINK_RE = /[\t ]*➡️ \[\[([^\]|]+)(?:\|[^\]]*)?\]\](?!.*➡️ \[\[)/;
const DONE_RE = /[\t ]*✅ [^✅]*$/;

// Runs `edit` on the lines of a note, keeping its line endings
export function editLines(text: string, edit: (lines: string[]) => string[]): string {
	return edit(splitLines(text)).join(text.includes('\r\n') ? '\r\n' : '\n');
}

export function splitLines(text: string): string[] {
	return text.split(/\r?\n/);
}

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
// outside a code block
function blockEnd(lines: string[], start: number, to: number): number {
	const base = width(/^[\t ]*/.exec(lines[start])?.[0] ?? '');
	let end = start + 1;
	let inCode = false;
	while (end < to) {
		const t = lines[end];
		const blank = t.trim() === '';
		if (blank ? !inCode : width(t.slice(0, t.length - t.trimStart().length)) <= base) break;
		if (isFence(t)) inCode = !inCode;
		end++;
	}
	while (lines[end - 1].trim() === '') end--;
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
	isHead: (p: ParsedLine, text: string, line: number) => boolean,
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
		if (!p.stamp || !isHead(p, text, i)) continue;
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

// Task text without the link and completion time, which differ between a task and its copy
function body(content: string): string {
	return content.replace(LINK_RE, '').replace(DONE_RE, '').trim();
}

// Migrated tasks whose copy is no longer in today's note, with their children.
// Copies are found by stamp; among equal stamps, by text. Tasks without a link (made before
// links existed) may have gone to any day, so they only count when `unlinked` is set.
export function collectMissing(
	lines: string[],
	fileDate: string,
	ctx: CarryCtx,
	today: string,
	todayLines: string[],
	unlinked: boolean,
): Missing {
	const out: Missing = { restored: [], linkLines: [], tasks: 0 };
	const wentToday = (p: ParsedLine, text: string) => {
		if (!MIGRATED_RE.test(p.checkbox)) return false;
		const target = linkTarget(text);
		return target === null ? unlinked : target === today;
	};

	const byStamp = new Map<string, { line: number; body: string }[]>();
	walkBlocks(lines, fileDate, ctx, wentToday, (start, end, _indent, date) => {
		for (let j = start; j < end; j++) {
			const p = parseLine(lines[j], ctx.isStamp);
			if (!p.stamp) continue;
			const key = `**${ctx.datedStamp(date, p.time)}**`;
			byStamp.set(key, [...(byStamp.get(key) ?? []), { line: j, body: body(p.content) }]);
		}
	});
	const present = new Set<number>();
	byStamp.forEach((sources, key) => {
		const copies = todayLines
			.filter((t) => t.includes(key))
			.map((t) => body(t.slice(t.indexOf(key) + key.length).replace(/^:/, '')));
		const edited = sources.filter((s) => {
			const at = copies.indexOf(s.body);
			if (at < 0) return true;
			copies.splice(at, 1);
			present.add(s.line);
			return false;
		});
		// Copies left over had their text edited
		edited.slice(0, copies.length).forEach((s) => present.add(s.line));
	});
	const isHead = (p: ParsedLine, text: string, line: number) => wentToday(p, text) && !present.has(line);

	const restore = (start: number, end: number, indent: string, date: string) => {
		const kept: [number, number][] = [];
		for (let j = start; j < end; j++) {
			const text = lines[j];
			const p = parseLine(text, ctx.isStamp);
			if (present.has(j)) {
				const childEnd = blockEnd(lines, j, end);
				kept.push([j + 1, childEnd]);
				j = childEnd - 1;
				continue;
			}
			const reopen = wentToday(p, text);
			const open = OPEN_RE.test(p.checkbox);
			const linked = linkTarget(text) === today;
			if (reopen || open) {
				out.tasks++;
				if (open || !linked) out.linkLines.push(j);
			}
			const copy = open && linked ? text.replace(LINK_RE, '') : reopen ? unmigrate(text, ctx.isStamp) : text;
			out.restored.push(redate(dedent(copy, indent), date, ctx));
		}
		// Below a child that is still in today, missing tasks come back on their own
		for (const [from, to] of kept) {
			walkBlocks(
				lines.slice(from, to),
				date,
				ctx,
				(p, text, n) => isHead(p, text, from + n),
				(s, e, ind, d) => restore(from + s, from + e, ind, d),
			);
		}
	};
	walkBlocks(lines, fileDate, ctx, isHead, restore);
	return out;
}

// Links a line returned in linkLines to today; an open one also becomes migrated
export function linkMigrated(text: string, isStamp: (s: string) => boolean, dest: string): string {
	const p = parseLine(text, isStamp);
	if (OPEN_RE.test(p.checkbox)) {
		const linked = linkTarget(text) === linkTarget(` ➡️ ${dest}`);
		return linked ? text.replace('[ ]', '[>]') : markMigrated(text, isStamp, dest);
	}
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
