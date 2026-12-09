// Opening windows read from a dedicated calendar (GCAL_AVAIL_ID).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getGrid } from '../../functions/api/_lib/booking-slots.js';
import { bookLesson } from '../../functions/api/_lib/booking.js';
import { zonedToUtc, toZonedIso } from '../../functions/api/_lib/tz.js';

function at(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  return zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5]);
}
const iso = (s) => toZonedIso(at(s));
const NOW = at('2026-12-09 12:00');
const FROM = at('2026-12-14 00:00');
const TO = at('2026-12-17 00:00');
let n = 0;
const ev = (summary, start, end, extra = {}) => ({
  id: 'e' + (++n), summary, status: 'confirmed', created: '2026-01-01T00:00:00Z',
  start: { dateTime: iso(start) }, end: { dateTime: iso(end) },
  description: 'privé', location: 'Lieu privé', ...extra,
});

// Fake client with three calendars; records which calendars were read.
function fakeGcal({ avail = [], dispo = [], busy = [] } = {}) {
  const read = [];
  const cals = { avail, dispo };
  return {
    read,
    async listEvents(id, { timeMin, timeMax }) {
      read.push(id);
      const a = Date.parse(timeMin), b = Date.parse(timeMax);
      return (cals[id] || []).filter((e) => Date.parse(e.start.dateTime) < b && Date.parse(e.end.dateTime) > a);
    },
    async freeBusy() { return busy.map(([s, e]) => ({ start: new Date(at(s)).toISOString(), end: new Date(at(e)).toISOString() })); },
    async insertEvent(cal, body) { const e = { ...body, id: 'new', created: '2026-12-09T00:00:00Z' }; cals[cal].push(e); return e; },
    async patchEvent() { return {}; },
    async deleteEvent() {},
  };
}

function grid(gcal, withAvail = true) {
  return getGrid({
    gcal, dispoCalendarId: 'dispo', mainCalendarId: 'main', availCalendarId: withAvail ? 'avail' : null,
    from: FROM, to: TO, now: NOW,
  });
}
const starts = (list) => list.map((s) => s.start);

test('window in the new calendar opens slots', async () => {
  const g = await grid(fakeGcal({ avail: [ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 18:30')] }));
  assert.deepEqual(starts(g.slots), [iso('2026-12-15 16:00'), iso('2026-12-15 16:30'), iso('2026-12-15 17:00')]);
  assert.equal(g.taken.length, 0);
  // never a title, place or description
  assert.ok([...g.slots, ...g.taken].every((s) => Object.keys(s).join() === 'start,end'));
});

test('title variants still count (accents, case, spaces)', async () => {
  const g = await grid(fakeGcal({ avail: [ev('  DISPO   Cours ', '2026-12-15 16:00', '2026-12-15 17:30')] }));
  assert.deepEqual(starts(g.slots), [iso('2026-12-15 16:00')]);
});

test('window shorter than 90 min: no slot', async () => {
  const g = await grid(fakeGcal({ avail: [ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 17:15')] }));
  assert.deepEqual(g.slots, []);
  assert.deepEqual(g.taken, []);
});

test('empty calendar: no slot (old "Dispo cours" in Piano Master do not open)', async () => {
  const g = await grid(fakeGcal({ avail: [], dispo: [ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 21:00')] }));
  assert.deepEqual(g.slots, []);
  assert.deepEqual(g.taken, []);
});

test('other events of the windows calendar neither open nor block', async () => {
  const g = await grid(fakeGcal({ avail: [
    ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 17:30'),
    ev('Note perso', '2026-12-15 16:00', '2026-12-15 17:30'),
    ev('Autre chose', '2026-12-16 16:00', '2026-12-16 20:00'),
  ] }));
  assert.deepEqual(starts(g.slots), [iso('2026-12-15 16:00')]);
});

test('deleted occurrence of a recurring window: no slot that day', async () => {
  const series = { recurringEventId: 'serie' };
  const g = await grid(fakeGcal({ avail: [
    ev('Dispo cours', '2026-12-14 16:00', '2026-12-14 17:30', series),
    ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 17:30', { ...series, status: 'cancelled' }),
    ev('Dispo cours', '2026-12-16 16:00', '2026-12-16 17:30', series),
  ] }));
  assert.deepEqual(starts(g.slots), [iso('2026-12-14 16:00'), iso('2026-12-16 16:00')]);
});

test('blocked by main calendar busy and by any Piano Master event; old "Dispo cours" there ignored', async () => {
  const g = await grid(fakeGcal({
    avail: [ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 21:00')],
    dispo: [
      ev('Cours — Tara', '2026-12-15 16:00', '2026-12-15 17:30'),
      ev('Dispo cours', '2026-12-15 18:00', '2026-12-15 19:00'), // transition leftover: ignored
    ],
    busy: [['2026-12-15 19:30', '2026-12-15 20:00']],
  }));
  assert.deepEqual(starts(g.slots), [iso('2026-12-15 17:30'), iso('2026-12-15 18:00')]);
  assert.deepEqual(starts(g.taken), [iso('2026-12-15 16:00'), iso('2026-12-15 16:30'), iso('2026-12-15 17:00'), iso('2026-12-15 18:30'), iso('2026-12-15 19:00'), iso('2026-12-15 19:30')]);
});

test('fallback without GCAL_AVAIL_ID: windows read from Piano Master, as before', async () => {
  const gcal = fakeGcal({
    avail: [ev('Dispo cours', '2026-12-16 16:00', '2026-12-16 21:00')],
    dispo: [ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 17:30')],
  });
  const g = await grid(gcal, false);
  assert.deepEqual(starts(g.slots), [iso('2026-12-15 16:00')]);
  assert.ok(!gcal.read.includes('avail'), 'the windows calendar is not read');
});

test('booking revalidates against the windows calendar', async () => {
  const gcal = fakeGcal({ avail: [ev('Dispo cours', '2026-12-15 16:00', '2026-12-15 17:30')] });
  const rec = { slug: 'tara', nom: 'Tara', accompagnement: 'sans_fin' };
  const store = { async load() { return { record: structuredClone(rec), history: [] }; }, async commit() {} };
  const config = { dispoId: 'dispo', mainId: 'main', availId: 'avail' };
  const ok = await bookLesson({ slug: 'tara', start: iso('2026-12-15 16:00'), now: NOW, gcal, store, config, dryRun: true });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const outside = await bookLesson({ slug: 'tara', start: iso('2026-12-16 16:00'), now: NOW, gcal, store, config, dryRun: true });
  assert.equal(outside.error, 'slot_taken');
});
