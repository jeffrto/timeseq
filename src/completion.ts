import type { Moment } from 'moment';

export const DURATION_RE = /^\((?=\d)(?:\d+d)?(?:\d+h)?(?:\d+m)?(?:\d+s)?\)$/;

export function formatDuration(ms: number): string {
	const total = Math.floor(ms / 1000);
	if (total < 60) return `${total}s`;
	const mins = Math.floor(total / 60);
	const days = Math.floor(mins / 1440);
	const hours = Math.floor((mins % 1440) / 60);
	const m = mins % 60;
	if (days) return `${days}d${hours ? `${hours}h` : ''}`;
	if (hours) return `${hours}h${m ? `${m}m` : ''}`;
	return `${m}m`;
}

export interface DoneOptions {
	timeFormat: string;
	dateFormat: string;
	duration: boolean;
}

// Text after "✅ ": time, prefixed by the date when finished on another day, plus the elapsed time.
export function doneText(start: Moment | null, end: Moment, o: DoneOptions): string {
	const otherDay = start !== null && !start.isSame(end, 'day');
	let text = (otherDay ? end.format(o.dateFormat) + ' ' : '') + end.format(o.timeFormat);
	if (o.duration && start) {
		const ms = end.diff(start);
		if (ms >= 0) text += ` (${formatDuration(ms)})`;
	}
	return text;
}
