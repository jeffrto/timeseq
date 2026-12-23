import { test } from 'node:test';
import assert from 'node:assert/strict';
import moment from 'moment';
import { DURATION_RE, doneText, formatDuration } from '../src/completion';

const opts = { timeFormat: 'HH:mm:ss', dateFormat: 'YYYY-MM-DD', duration: true };
const at = (s: string) => moment(s, 'YYYY-MM-DD HH:mm:ss', true);

test('formatDuration', () => {
	assert.equal(formatDuration(45_000), '45s');
	assert.equal(formatDuration(5 * 60_000), '5m');
	assert.equal(formatDuration((3 * 60 + 17) * 60_000), '3h17m');
	assert.equal(formatDuration(2 * 3_600_000), '2h');
	assert.equal(formatDuration((26 * 60 + 5) * 60_000), '1d2h');
	assert.equal(formatDuration(48 * 3_600_000), '2d');
	for (const ms of [45_000, 3_600_000, 26 * 3_600_000]) assert.ok(DURATION_RE.test(`(${formatDuration(ms)})`));
});

test('doneText: same day shows time and duration', () => {
	assert.equal(doneText(at('2026-12-22 10:32:47'), at('2026-12-22 13:50:16'), opts), '13:50:16 (3h17m)');
});

test('doneText: other day adds date', () => {
	assert.equal(
		doneText(at('2026-12-22 10:00:00'), at('2026-12-23 09:10:00'), opts),
		'2026-12-23 09:10:00 (23h10m)',
	);
});

test('doneText: no duration, no start, negative', () => {
	assert.equal(doneText(at('2026-12-22 10:00:00'), at('2026-12-22 11:00:00'), { ...opts, duration: false }), '11:00:00');
	assert.equal(doneText(null, at('2026-12-22 11:00:00'), opts), '11:00:00');
	assert.equal(doneText(at('2026-12-22 12:00:00'), at('2026-12-22 11:00:00'), opts), '11:00:00');
});
