// Moves open stamped tasks from an older daily note into today's. Pure, line-based.
import { isFence, isHeading, parseLine } from './logic';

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

const OPEN_RE = /^\[ \]/;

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

// An open stamped task is carried with every more-indented line below it.
// With terms, only tasks whose own line contains one of them are carried.
export function collectOpen(lines: string[], fileDate: string, ctx: CarryCtx, terms: string[] = []): Collected {
	const carried: string[] = [];
	const marked: number[] = [];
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
		if (!p.stamp || !OPEN_RE.test(p.checkbox) || !matchesAny(p.content, terms)) continue;

		const base = width(p.indent);
		let end = i + 1;
		while (end < lines.length) {
			const t = lines[end];
			if (t.trim() === '' || width(t.slice(0, t.length - t.trimStart().length)) <= base) break;
			end++;
		}
		for (let j = i; j < end; j++) {
			const t = lines[j];
			const c = parseLine(t, ctx.isStamp);
			if (OPEN_RE.test(c.checkbox)) marked.push(j);
			const dedented = t.startsWith(p.indent) ? t.slice(p.indent.length) : t.trimStart();
			carried.push(redate(dedented, date, ctx));
		}
		i = end - 1;
	}
	return { carried, marked };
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
