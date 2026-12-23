import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectOpen, insertCarried, markMigrated, matchesAny, parseTerms } from '../src/carry';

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
