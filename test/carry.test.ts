import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	collectMissing,
	collectOpen,
	editLines,
	insertCarried,
	linkMigrated,
	linkTarget,
	markMigrated,
	matchesAny,
	parseTerms,
	unmigrate,
} from '../src/carry';

const TIME = /^\d\d:\d\d:\d\d$/;
const DATED = /^\d{4}-\d{2}-\d{2} \d\d:\d\d:\d\d$/;
const ctx = {
	isStamp: (s: string) => TIME.test(s) || DATED.test(s),
	headerDate: (line: string) => /^#+\s*\[\[(\d{4}-\d{2}-\d{2})\]\]/.exec(line)?.[1] ?? null,
	datedStamp: (date: string, time: string) => (DATED.test(time) ? time : `${date} ${time}`),
};

test('collects open stamped tasks with their children', () => {
	const lines = [
		'## [[2026-12-22]]',
		'- [ ] **09:00:00**: buy mouse',
		'- [x] **09:10:00**: done ✅ 10:00:00',
		'- [ ] **09:20:00**: trip',
		'\t- [ ] **09:21:00**: charger',
		'\t- [x] **09:22:00**: notebook ✅ 09:30:00',
		'- **09:30:00**: just a note',
		'- [ ] template task',
	];
	const r = collectOpen(lines, '2026-12-22', ctx);
	assert.deepEqual(r.carried, [
		'- [ ] **2026-12-22 09:00:00**: buy mouse',
		'- [ ] **2026-12-22 09:20:00**: trip',
		'\t- [ ] **2026-12-22 09:21:00**: charger',
		'\t- [x] **2026-12-22 09:22:00**: notebook ✅ 09:30:00',
	]);
	assert.deepEqual(r.marked, [1, 3, 4]);
});

test('open child under a done parent is carried alone, dedented', () => {
	const lines = ['- [x] **09:00:00**: parent ✅ 10:00:00', '\t- [ ] **09:01:00**: child'];
	const r = collectOpen(lines, '2026-12-22', ctx);
	assert.deepEqual(r.carried, ['- [ ] **2026-12-22 09:01:00**: child']);
	assert.deepEqual(r.marked, [1]);
});

test('uses the section date and keeps already dated stamps', () => {
	const lines = [
		'## [[2026-12-22]]',
		'- [ ] **2026-12-20 08:00:00**: old',
		'## [[2026-12-23]]',
		'- [ ] **00:30:00**: after midnight',
		'```',
		'- [ ] **01:00:00**: in code',
		'```',
	];
	const r = collectOpen(lines, '2026-12-22', ctx);
	assert.deepEqual(r.carried, ['- [ ] **2026-12-20 08:00:00**: old', '- [ ] **2026-12-23 00:30:00**: after midnight']);
});

test('migrated tasks are not collected again', () => {
	const lines = ['- [ ] **09:00:00**: a', '\t- [ ] **09:01:00**: b'];
	const r = collectOpen(lines, '2026-12-22', ctx);
	const after = lines.map((t, n) => (r.marked.includes(n) ? markMigrated(t, ctx.isStamp, '[[2026-12-23]]') : t));
	assert.deepEqual(after, ['- [>] **09:00:00**: a ➡️ [[2026-12-23]]', '\t- [>] **09:01:00**: b ➡️ [[2026-12-23]]']);
	assert.deepEqual(collectOpen(after, '2026-12-22', ctx).carried, []);
});

test('inserts at the end of today section, before trailing blanks and next heading', () => {
	const lines = ['## [[2026-12-23]]', '- **10:00:00**: x', '', '## Other', 'y'];
	assert.deepEqual(insertCarried(lines, '2026-12-23', ['- [ ] c'], ctx), [
		'## [[2026-12-23]]',
		'- **10:00:00**: x',
		'- [ ] c',
		'',
		'## Other',
		'y',
	]);
	assert.deepEqual(insertCarried(['## [[2026-12-23]]', ''], '2026-12-23', ['- [ ] c'], ctx), [
		'## [[2026-12-23]]',
		'- [ ] c',
		'',
	]);
});

test('adds today heading when missing', () => {
	assert.deepEqual(insertCarried(['# Title', 'text', ''], '2026-12-23', ['- [ ] c'], ctx), [
		'# Title',
		'text',
		'',
		'## [[2026-12-23]]',
		'- [ ] c',
		'',
	]);
	assert.deepEqual(insertCarried([''], '2026-12-23', ['- [ ] c'], ctx), ['## [[2026-12-23]]', '- [ ] c', '']);
});

test('markMigrated leaves non-open lines alone', () => {
	for (const t of ['- [x] **09:00:00**: a', '- [>] **09:00:00**: a ➡️ [[2026-12-23]]', '- **09:00:00**: a']) {
		assert.equal(markMigrated(t, ctx.isStamp, '[[2026-12-24]]'), t);
	}
});

test('parseTerms and matchesAny', () => {
	assert.deepEqual(parseTerms(' #Urgente, comprar ,, '), ['#urgente', 'comprar']);
	assert.deepEqual(parseTerms(''), []);
	assert.ok(matchesAny('anything', []));
	assert.ok(matchesAny('Comprar mouse', ['comprar']));
	assert.ok(!matchesAny('ligar pro joão', ['#urgente', 'comprar']));
});

test('filter carries only matching tasks; a matching child goes alone', () => {
	const lines = [
		'- [ ] **09:00:00**: comprar mouse',
		'- [ ] **09:10:00**: viagem',
		'\t- [ ] **09:11:00**: comprar adaptador',
		'\t- [ ] **09:12:00**: notebook',
		'- [ ] **09:20:00**: ligar #urgente',
	];
	const r = collectOpen(lines, '2026-12-22', ctx, ['comprar', '#urgente']);
	assert.deepEqual(r.carried, [
		'- [ ] **2026-12-22 09:00:00**: comprar mouse',
		'- [ ] **2026-12-22 09:11:00**: comprar adaptador',
		'- [ ] **2026-12-22 09:20:00**: ligar #urgente',
	]);
	assert.deepEqual(r.marked, [0, 2, 4]);
});

const TODAY = '2026-12-23';
const LINK = ' ➡️ [[2026-12-23]]';
const missing = (lines: string[], today: string[] = [], unlinked = true) =>
	collectMissing(lines, '2026-12-22', ctx, TODAY, today, unlinked);

test('unmigrate and linkTarget', () => {
	assert.equal(unmigrate('\t- [>] **09:00:00**: a ➡️ [[2026/12/2026-12-23|2026-12-23]]', ctx.isStamp), '\t- [ ] **09:00:00**: a');
	assert.equal(unmigrate('- [>] **09:00:00**: a', ctx.isStamp), '- [ ] **09:00:00**: a');
	assert.equal(unmigrate('- [x] **09:00:00**: a', ctx.isStamp), '- [x] **09:00:00**: a');
	assert.equal(linkTarget('- [>] a ➡️ [[2026/12/2026-12-23|2026-12-23]]'), '2026/12/2026-12-23');
	assert.equal(linkTarget('- [>] see [[other]] ➡️ [[2026-12-23]]'), '2026-12-23');
	assert.equal(linkTarget('- [>] see [[other]]'), null);
});

test('restores a task missing from today, once', () => {
	const lines = ['- [>] **09:00:00**: a' + LINK, '- [>] **2026-12-20 08:00:00**: b' + LINK, '- [ ] **09:05:00**: open'];
	const r = missing(lines);
	assert.deepEqual(r.restored, ['- [ ] **2026-12-22 09:00:00**: a', '- [ ] **2026-12-20 08:00:00**: b']);
	assert.deepEqual(r.linkLines, []);
	assert.equal(r.tasks, 2);
	assert.deepEqual(missing(lines, insertCarried([''], TODAY, r.restored, ctx)).restored, []);
});

test('a copy finished today is not restored', () => {
	const r = missing(['- [>] **09:00:00**: a' + LINK], ['- [x] **2026-12-22 09:00:00**: a ✅ 10:00:00']);
	assert.deepEqual(r.restored, []);
});

test('ignores links to other days; unlinked tasks only when allowed', () => {
	const lines = ['- [>] **09:00:00**: a ➡️ [[2026-12-21]]', '- [>] **09:01:00**: b'];
	const r = missing(lines);
	assert.deepEqual(r.restored, ['- [ ] **2026-12-22 09:01:00**: b']);
	assert.deepEqual(r.linkLines, [1]);
	assert.equal(linkMigrated(lines[1], ctx.isStamp, '[[2026-12-23]]'), '- [>] **09:01:00**: b' + LINK);
	assert.deepEqual(missing(lines, [], false).restored, []);
});

test('restores children inside the block', () => {
	const lines = [
		'- [>] **09:00:00**: trip' + LINK,
		'\t- [>] **09:01:00**: charger' + LINK,
		'\t- [x] **09:02:00**: notebook ✅ 09:30:00',
		'\t- [>] **09:03:00**: moved ➡️ [[2026-12-21]]',
		'\t- [ ] **09:04:00**: added later',
		'\tnote',
	];
	const r = missing(lines);
	assert.deepEqual(r.restored, [
		'- [ ] **2026-12-22 09:00:00**: trip',
		'\t- [ ] **2026-12-22 09:01:00**: charger',
		'\t- [x] **2026-12-22 09:02:00**: notebook ✅ 09:30:00',
		'\t- [>] **2026-12-22 09:03:00**: moved ➡️ [[2026-12-21]]',
		'\t- [ ] **2026-12-22 09:04:00**: added later',
		'\tnote',
	]);
	// The open child is now in today too, so the next carry over must not copy it again
	assert.deepEqual(r.linkLines, [4]);
	assert.equal(linkMigrated(lines[4], ctx.isStamp, '[[2026-12-23]]'), '\t- [>] **09:04:00**: added later' + LINK);
	assert.equal(r.tasks, 3);
});

test('child under a done parent that was not carried comes back alone', () => {
	const child = '\t- [>] **09:01:00**: child' + LINK;
	const alone = ['- [ ] **2026-12-22 09:01:00**: child'];
	assert.deepEqual(missing(['- [x] **09:00:00**: parent ✅ 10:00:00', child]).restored, alone);
});

test('children still in today are not duplicated', () => {
	const lines = [
		'- [>] **09:00:00**: trip' + LINK,
		'\t- [>] **09:01:00**: bag' + LINK,
		'\t\tbag note',
		'\t\t- [>] **09:02:00**: socks' + LINK,
		'\t- [>] **09:03:00**: tickets' + LINK,
	];
	const r = missing(lines, ['- [ ] **2026-12-22 09:01:00**: bag', '\tbag note']);
	assert.deepEqual(r.restored, []);
	assert.deepEqual(r.today, [
		'- [ ] **2026-12-22 09:00:00**: trip',
		'\t- [ ] **2026-12-22 09:01:00**: bag',
		'\t\tbag note',
		'\t\t- [ ] **2026-12-22 09:02:00**: socks',
		'\t- [ ] **2026-12-22 09:03:00**: tickets',
	]);
	assert.equal(r.tasks, 3);
});

test('restore skips code blocks and uses the section date', () => {
	const lines = [
		'- [>] **08:00:00**: no section' + LINK,
		'## [[2026-12-21]]',
		'- [>] **09:00:00**: a' + LINK,
		'## Other',
		'- [>] **10:00:00**: b' + LINK,
		'```',
		'- [>] **11:00:00**: code' + LINK,
		'```',
	];
	assert.deepEqual(missing(lines).restored, [
		'- [ ] **2026-12-22 08:00:00**: no section',
		'- [ ] **2026-12-21 09:00:00**: a',
		'- [ ] **2026-12-22 10:00:00**: b',
	]);
});

test('tasks sharing a stamp are told apart', () => {
	const lines = ['- [>] **09:00:00**: buy mouse' + LINK, '- [>] **09:00:00**: call Ana' + LINK];
	const mouse = '- [x] **2026-12-22 09:00:00**: buy mouse ✅ 10:00:00';
	const ana = '- [ ] **2026-12-22 09:00:00**: call Ana';
	assert.deepEqual(missing(lines, [mouse]).restored, [ana]);
	assert.deepEqual(missing(lines, [ana]).restored, ['- [ ] **2026-12-22 09:00:00**: buy mouse']);
	// An edited copy still counts as present
	assert.deepEqual(missing(lines, [mouse, ana + ' tomorrow']).restored, []);
});

test('text after the link is kept and the link still counts', () => {
	assert.equal(linkTarget('- [>] a ➡️ [[2026-12-21]] ^abc'), '2026-12-21');
	assert.deepEqual(missing(['- [>] **09:00:00**: a ➡️ [[2026-12-21]] ^abc']).restored, []);
	const r = missing(['- [>] **09:00:00**: a' + LINK + ' ^abc'], [], false);
	assert.deepEqual(r.restored, ['- [ ] **2026-12-22 09:00:00**: a ^abc']);
	assert.deepEqual(r.linkLines, []);
});

test('open child already linked to today is marked without a second link', () => {
	const lines = ['- [>] **09:00:00**: trip' + LINK, '\t- [ ] **09:01:00**: bag' + LINK];
	const r = missing(lines);
	assert.deepEqual(r.restored, ['- [ ] **2026-12-22 09:00:00**: trip', '\t- [ ] **2026-12-22 09:01:00**: bag']);
	assert.deepEqual(r.linkLines, [1]);
	assert.equal(linkMigrated(lines[1], ctx.isStamp, '[[2026-12-23]]'), '\t- [>] **09:01:00**: bag' + LINK);
});

test('a blank line inside a nested code block does not end the block', () => {
	const code = ['\t```', '\tx', '', '\ty', '\t```'];
	const lines = ['- [ ] **09:00:00**: a', ...code, '- [ ] **09:10:00**: b'];
	const r = collectOpen(lines, '2026-12-22', ctx);
	assert.deepEqual(r.carried, ['- [ ] **2026-12-22 09:00:00**: a', ...code, '- [ ] **2026-12-22 09:10:00**: b']);
	assert.deepEqual(r.marked, [0, 6]);
	// An unclosed fence ends with the list item
	const open = ['- [ ] **09:00:00**: a', '\t```', '\tx', '', 'text'];
	assert.deepEqual(collectOpen(open, '2026-12-22', ctx).carried, ['- [ ] **2026-12-22 09:00:00**: a', '\t```', '\tx']);
});

test('editLines keeps the line endings of the note', () => {
	const add = (lines: string[]) => [...lines.slice(0, 1), 'x', ...lines.slice(1)];
	assert.equal(editLines('a\r\nb\r\n', add), 'a\r\nx\r\nb\r\n');
	assert.equal(editLines('a\nb\n', add), 'a\nx\nb\n');
});

const src = (time: string, text: string) => `- [>] **${time}**: ${text}${LINK}`;
const copy = (time: string, text: string) => `- [ ] **2026-12-22 ${time}**: ${text}`;

test('a parent comes back above its children, in the original order', () => {
	const lines = [
		src('09:00:00', 'trip'),
		'\t' + src('09:01:00', 'charger'),
		'\t' + src('09:02:00', 'tickets'),
		'\t' + src('09:03:00', 'bag'),
		'\t\t' + src('09:04:00', 'socks'),
		'\t' + src('09:05:00', 'hat'),
	];
	const all = [
		copy('09:00:00', 'trip'),
		'\t' + copy('09:01:00', 'charger'),
		'\t' + copy('09:02:00', 'tickets'),
		'\t' + copy('09:03:00', 'bag'),
		'\t\t' + copy('09:04:00', 'socks'),
		'\t' + copy('09:05:00', 'hat'),
	];
	const before = ['## [[2026-12-23]]', '- first'];
	const after = ['- last', ''];
	// Whatever is deleted, the note goes back to how it was
	for (let mask = 1; mask < 1 << all.length; mask++) {
		const kept = all.filter((_, n) => !(mask & (1 << n)));
		if (!kept.length) continue;
		const r = missing(lines, [...before, ...kept, ...after]);
		assert.deepEqual(r.restored, [], `mask ${mask}`);
		assert.deepEqual([...r.today].sort(), [...before, ...all, ...after].sort(), `mask ${mask}`);
		assert.equal(r.today.indexOf(all[0]), 2, `mask ${mask}`);
		assert.equal(r.today.indexOf(all[4]), r.today.indexOf(all[3]) + 1, `mask ${mask}`);
		assert.deepEqual(missing(lines, r.today).today, r.today);
	}
});

test('a parent goes to the end when it would take over other sub-items', () => {
	const lines = [src('09:00:00', 'trip'), '\t' + src('09:01:00', 'tickets')];
	const today = ['- other', '\t' + copy('09:01:00', 'tickets'), '\t- sub-item of other'];
	const r = missing(lines, today);
	assert.deepEqual(r.today, today);
	assert.deepEqual(r.restored, [copy('09:00:00', 'trip')]);
});

test('a child goes below its parent wherever the parent is', () => {
	const lines = [src('09:00:00', 'trip'), '\t' + src('09:01:00', 'tickets'), '\t\tnote'];
	const r = missing(lines, ['- group', '\t' + copy('09:00:00', 'trip'), '- last']);
	assert.deepEqual(r.restored, []);
	assert.deepEqual(r.today, [
		'- group',
		'\t' + copy('09:00:00', 'trip'),
		'\t\t' + copy('09:01:00', 'tickets'),
		'\t\t\tnote',
		'- last',
	]);
});

test('several parents in a row each go back above their own children', () => {
	const names = ['a', 'b', 'c'];
	const lines = names.flatMap((n, i) => [src(`09:0${i}:00`, n), '\t' + src(`10:0${i}:00`, `${n} child`)]);
	const all = names.flatMap((n, i) => [copy(`09:0${i}:00`, n), '\t' + copy(`10:0${i}:00`, `${n} child`)]);
	const r = missing(lines, all.filter((t) => t.startsWith('\t')));
	assert.deepEqual(r.today, all);
	assert.deepEqual(r.restored, []);
});

test('a parent takes back children that are in another order', () => {
	const lines = [src('09:00:00', 'trip'), ...['a', 'b', 'c'].map((n, i) => '\t' + src(`09:0${i + 1}:00`, n))];
	const child = (i: number, n: string) => '\t' + copy(`09:0${i}:00`, n);
	const kept = [child(1, 'a'), child(3, 'c'), child(2, 'b')];
	const r = missing(lines, [...kept, '- last']);
	assert.deepEqual(r.today, [copy('09:00:00', 'trip'), ...kept, '- last']);
	assert.deepEqual(r.restored, []);
	assert.deepEqual(missing(lines, [child(3, 'c'), child(1, 'a'), '- last']).today, [
		copy('09:00:00', 'trip'),
		child(2, 'b'),
		child(3, 'c'),
		child(1, 'a'),
		'- last',
	]);
});
