// Booking slots — run with: node --test tests/
// Fake Google client: no network, no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeSlots, getSlots, parseRange, isDispoEvent } from '../../functions/api/_lib/booking-slots.js';
import { zonedToUtc, toZonedIso, tzOffsetMinutes } from '../../functions/api/_lib/tz.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// Montréal wall clock → epoch ms. at('2026-12-15 18:00')
function at(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  return zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5]);
}
const iso = (s) => toZonedIso(at(s));
const ev = (summary, start, end, extra = {}) => ({
  id: 'ev-' + Math.random().toString(36).slice(2),
  summary, status: 'confirmed',
  start: { dateTime: iso(start) }, end: { dateTime: iso(end) },
  location: 'Studio secret', description: 'Note privée', ...extra,
});
const busy = (start, end) => ({ start: new Date(at(start)).toISOString(), end: new Date(at(end)).toISOString() });
const starts = (slots) => slots.map((s) => s.start);

function fakeGcal({ dispo = [], main = [] } = {}) {
  const calls = [];
  return {
    calls,
    async listEvents(calendarId, range) { calls.push(['list', calendarId, range]); return dispo; },
    async freeBusy(calendarId, range) { calls.push(['freeBusy', calendarId, range]); return main; },
  };
}

const NOW = at('2026-12-10 09:00');
const RANGE = { from: at('2026-12-10 00:00'), to: at('2026-12-31 00:00') };

test('tz: Toronto offsets and ISO output', () => {
  assert.equal(tzOffsetMinutes(at('2026-12-15 12:00')), -300);
  assert.equal(tzOffsetMinutes(at('2027-07-01 12:00')), -240);
  assert.equal(iso('2026-12-15 19:00'), '2026-12-15T19:00:00-05:00');
  assert.equal(iso('2027-07-01 19:30'), '2027-07-01T19:30:00-04:00');
});

test('"Dispo cours" title: accents, case and spaces ignored', () => {
  assert.ok(isDispoEvent({ summary: 'Dispo cours' }));
  assert.ok(isDispoEvent({ summary: '  dispo   COURS ' }));
  assert.ok(!isDispoEvent({ summary: 'Cours — Japhet' }));
  assert.ok(!isDispoEvent({ summary: 'Dispo cours piano' }));
});

test('whole window: 90-min blocks every 30 min', () => {
  const slots = computeSlots({ dispoEvents: [ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 21:00')], ...RANGE, now: NOW });
  assert.deepEqual(starts(slots), [
    '2026-12-15T18:00:00-05:00', '2026-12-15T18:30:00-05:00',
    '2026-12-15T19:00:00-05:00', '2026-12-15T19:30:00-05:00',
  ]);
  assert.equal(slots[0].end, '2026-12-15T19:30:00-05:00');
});

test('partial window: unaligned start is moved to the next half-hour', () => {
  const slots = computeSlots({ dispoEvents: [ev('Dispo cours', '2026-12-15 18:10', '2026-12-15 20:20')], ...RANGE, now: NOW });
  assert.deepEqual(starts(slots), ['2026-12-15T18:30:00-05:00']);
});

test('window shorter than 90 min gives nothing', () => {
  const slots = computeSlots({ dispoEvents: [ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 19:20')], ...RANGE, now: NOW });
  assert.deepEqual(slots, []);
});

test('main calendar busy time straddling the window', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 21:00')],
    mainBusy: [busy('2026-12-15 17:00', '2026-12-15 18:45')],
    ...RANGE, now: NOW,
  });
  // free 18:45 → 21:00 : 19:00 and 19:30
  assert.deepEqual(starts(slots), ['2026-12-15T19:00:00-05:00', '2026-12-15T19:30:00-05:00']);
});

test('busy time in the middle splits the window', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2026-12-15 15:00', '2026-12-15 21:00')],
    mainBusy: [busy('2026-12-15 16:45', '2026-12-15 19:15')],
    ...RANGE, now: NOW,
  });
  // 15:00 → 16:45 : 15:00 ; 19:15 → 21:00 : 19:30
  assert.deepEqual(starts(slots), ['2026-12-15T15:00:00-05:00', '2026-12-15T19:30:00-05:00']);
});

test('other events of the Piano Master calendar (booked lessons) block time', () => {
  const slots = computeSlots({
    dispoEvents: [
      ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 22:00'),
      ev('Cours — Tara', '2026-12-15 19:00', '2026-12-15 20:30'),
    ],
    ...RANGE, now: NOW,
  });
  assert.deepEqual(starts(slots), ['2026-12-15T20:30:00-05:00']);
});

test('cancelled events are ignored', () => {
  const slots = computeSlots({
    dispoEvents: [
      ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 19:30'),
      ev('Cours — Tara', '2026-12-15 18:00', '2026-12-15 19:30', { status: 'cancelled' }),
    ],
    ...RANGE, now: NOW,
  });
  assert.deepEqual(starts(slots), ['2026-12-15T18:00:00-05:00']);
});

test('all-day event on the Piano Master calendar blocks the whole day', () => {
  const slots = computeSlots({
    dispoEvents: [
      ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 21:00'),
      { id: 'x', summary: 'Vacances', status: 'confirmed', start: { date: '2026-12-15' }, end: { date: '2026-12-16' } },
    ],
    ...RANGE, now: NOW,
  });
  assert.deepEqual(slots, []);
});

test('24-hour notice: nothing starts before now + 24 h', () => {
  const now = at('2026-12-14 19:15');
  const slots = computeSlots({
    dispoEvents: [
      ev('Dispo cours', '2026-12-14 20:00', '2026-12-14 22:00'), // same day: too soon
      ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 21:00'),
    ],
    ...RANGE, now,
  });
  // earliest = 15 déc 19:15 → next half-hour 19:30
  assert.deepEqual(starts(slots), ['2026-12-15T19:30:00-05:00']);
});

test('24-hour notice exactly on a boundary is allowed', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 19:30')],
    ...RANGE, now: at('2026-12-14 18:00'),
  });
  assert.deepEqual(starts(slots), ['2026-12-15T18:00:00-05:00']);
});

test('DST spring forward (14 March 2027): 90 real minutes across the gap', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2027-03-14 00:30', '2027-03-14 04:00')],
    from: at('2027-03-13 00:00'), to: at('2027-03-16 00:00'), now: at('2027-03-01 12:00'),
  });
  // 01:30 EST + 90 min = 04:00 EDT (02:00 → 03:00 skipped)
  assert.deepEqual(slots.map((s) => [s.start, s.end]), [
    ['2027-03-14T00:30:00-05:00', '2027-03-14T03:00:00-04:00'],
    ['2027-03-14T01:00:00-05:00', '2027-03-14T03:30:00-04:00'],
    ['2027-03-14T01:30:00-05:00', '2027-03-14T04:00:00-04:00'],
  ]);
  for (const s of slots) assert.equal(Date.parse(s.end) - Date.parse(s.start), 90 * 60 * 1000);
});

test('DST spring forward: evening slots carry the summer offset', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2027-03-14 18:00', '2027-03-14 19:30')],
    from: at('2027-03-13 00:00'), to: at('2027-03-16 00:00'), now: at('2027-03-01 12:00'),
  });
  assert.deepEqual(starts(slots), ['2027-03-14T18:00:00-04:00']);
});

test('DST fall back (1 November 2026): repeated hour, no duplicate slot', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2026-11-01 00:00', '2026-11-01 03:00')],
    from: at('2026-10-31 00:00'), to: at('2026-11-02 00:00'), now: at('2026-10-20 12:00'),
  });
  // window lasts 4 real hours (01:00–02:00 happens twice)
  const s = starts(slots);
  assert.equal(new Set(s).size, s.length);
  assert.equal(s[0], '2026-11-01T00:00:00-04:00');
  assert.ok(s.includes('2026-11-01T01:00:00-04:00'));
  assert.ok(s.includes('2026-11-01T01:00:00-05:00'));
  assert.equal(slots[slots.length - 1].end, '2026-11-01T03:00:00-05:00');
  for (const x of slots) assert.equal(Date.parse(x.end) - Date.parse(x.start), 90 * 60 * 1000);
});

test('slots stay inside the requested range', () => {
  const slots = computeSlots({
    dispoEvents: [ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 21:00')],
    from: at('2026-12-15 19:00'), to: at('2026-12-15 20:45'), now: NOW,
  });
  assert.deepEqual(starts(slots), ['2026-12-15T19:00:00-05:00']);
});

test('only start and end leave the API (no title, place, description)', async () => {
  const gcal = fakeGcal({
    dispo: [
      ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 21:00', { extendedProperties: { private: { mh: 'x' } } }),
      ev('Rendez-vous médecin', '2026-12-16 18:00', '2026-12-16 19:00'),
    ],
    main: [busy('2026-12-15 20:00', '2026-12-15 21:00')],
  });
  const slots = await getSlots({ gcal, dispoCalendarId: 'dispo-id', mainCalendarId: 'main-id', ...RANGE, now: NOW });
  assert.ok(slots.length > 0);
  for (const s of slots) assert.deepEqual(Object.keys(s).sort(), ['end', 'start']);
  const json = JSON.stringify(slots);
  for (const word of ['Dispo', 'médecin', 'Studio', 'privée', 'mh']) assert.ok(!json.includes(word), word);
  // reads: Piano Master events + freeBusy of the main calendar only
  assert.deepEqual(gcal.calls.map((c) => [c[0], c[1]]).sort(), [['freeBusy', 'main-id'], ['list', 'dispo-id']]);
});

test('Google failure propagates (fail closed)', async () => {
  const gcal = fakeGcal();
  gcal.freeBusy = async () => { throw new Error('gcal_http_403'); };
  await assert.rejects(getSlots({ gcal, dispoCalendarId: 'd', mainCalendarId: 'm', ...RANGE, now: NOW }));
});

test('parseRange: defaults, Montréal days, 21-day limit', () => {
  const now = at('2026-12-10 09:00');
  const d = parseRange(null, null, now);
  assert.equal(d.from, now);
  assert.equal(d.to, at('2026-12-31 00:00'));

  const days = parseRange('2026-12-15', '2026-12-16', now);
  assert.equal(days.from, at('2026-12-15 00:00'));
  assert.equal(days.to, at('2026-12-17 00:00')); // `to` inclusive

  assert.ok(!parseRange('2026-12-01', '2026-12-21', now).error);   // 21 days
  assert.equal(parseRange('2026-12-01', '2026-12-22', now).error, 'range_too_long');
  assert.ok(!parseRange('2027-03-01', '2027-03-21', now).error);   // 21 days across DST
  assert.equal(parseRange('2026-12-16', '2026-12-15', now).error, 'bad_range');
  assert.equal(parseRange('demain', null, now).error, 'bad_date');
  assert.ok(!parseRange('2026-12-15T10:00:00+01:00', '2026-12-20T10:00:00Z', now).error);
  assert.equal(parseRange('2026-12-15T10:00:00', null, now).error, 'bad_date'); // offset required
  assert.ok(DAY > 0);
});
