// Admin changes of booked lessons move their Google events (same id).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applySessionAction, effectiveSessions, cleanSessions, publicSessions } from '../../functions/api/_lib/sessions.js';
import { syncSessions, syncMovedEvents, applySyncFlags, pendingBookings, movedBookings } from '../../functions/api/_lib/booking-sync.js';
import { bookLesson } from '../../functions/api/_lib/booking.js';
import { zonedToUtc, toZonedIso } from '../../functions/api/_lib/tz.js';

function at(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  return zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5]);
}
const iso = (s) => toZonedIso(at(s));

function weekly(first, heure) {
  const [y, m, d] = first.split('-').map(Number);
  return Array.from({ length: 8 }, (_, k) => ({
    n: k + 1, date: new Date(Date.UTC(y, m - 1, d + 7 * k)).toISOString().slice(0, 10), heure,
  }));
}

// Session 1 from 15 Dec, Tuesdays 17:00; lessons 1 and 3 booked.
function record() {
  const cours = weekly('2026-12-15', '17:00');
  cours[0] = { ...cours[0], event_id: 'evtA', booked_by: 'eleve', event_link: 'https://calendar.google.com/x' };
  cours[2] = { ...cours[2], event_id: 'evtC', booked_by: 'eleve' };
  return { slug: 'japhet', nom: 'Japhet', accompagnement: 'avec_fin', sessions: [{ n: 1, cours, initial: cours.map((c) => ({ date: c.date, heure: c.heure })) }] };
}

function fakeGcal({ fail = false } = {}) {
  const patches = [];
  return {
    patches,
    async patchEvent(cal, id, fields) {
      if (fail) { const e = new Error('gcal_http_503'); e.status = 503; throw e; }
      patches.push({ cal, id, start: fields.start.dateTime, end: fields.end.dateTime });
      return { id };
    },
  };
}

// What the admin endpoint does: action, then sync, then store.
async function adminAction(rec, body, gcal) {
  const before = effectiveSessions(rec, []);
  const res = applySessionAction(rec, [], body);
  assert.equal(res.ok, true, JSON.stringify(res));
  const sync = await syncSessions({ before, after: res.sessions, gcal, calendarId: 'dispo' });
  return { rec: { ...rec, sessions: cleanSessions(sync.sessions) }, sync };
}

test('shifting a booked lesson moves its event (same id, +7 days, same time)', async () => {
  const gcal = fakeGcal();
  const { rec, sync } = await adminAction(record(), { action: 'shift', session: 1, cours: 3 }, gcal);
  assert.deepEqual(gcal.patches, [{ cal: 'dispo', id: 'evtC', start: iso('2027-01-05 17:00'), end: iso('2027-01-05 18:30') }]);
  assert.equal(sync.failed, 0);
  assert.equal(rec.sessions[0].cours[2].date, '2027-01-05');
  assert.equal(rec.sessions[0].cours[2].event_id, 'evtC');
  assert.equal(rec.sessions[0].cours[0].date, '2026-12-15', 'lesson 1 untouched, not patched');
});

test('chain shift from lesson 1: every booked lesson after it moves', async () => {
  const gcal = fakeGcal();
  const { rec } = await adminAction(record(), { action: 'shift', session: 1, cours: 1 }, gcal);
  assert.deepEqual(gcal.patches.map((p) => [p.id, p.start]), [
    ['evtA', iso('2026-12-22 17:00')],
    ['evtC', iso('2027-01-05 17:00')],
  ]);
  assert.equal(rec.sessions[0].cours[7].date, '2027-02-09');
});

test('manual time change of a booked lesson moves the event', async () => {
  const gcal = fakeGcal();
  await adminAction(record(), { action: 'set', session: 1, cours: 1, heure: '18:30' }, gcal);
  assert.deepEqual(gcal.patches.map((p) => [p.id, p.start, p.end]), [['evtA', iso('2026-12-15 18:30'), iso('2026-12-15 20:00')]]);
});

test('unrelated change: no Google call', async () => {
  const gcal = fakeGcal();
  await adminAction(record(), { action: 'set', session: 1, cours: 2, heure: '18:00' }, gcal);
  assert.equal(gcal.patches.length, 0);
});

test('Google fails: new dates kept, lessons flagged, retry clears the flag', async () => {
  const { rec, sync } = await adminAction(record(), { action: 'shift', session: 1, cours: 1 }, fakeGcal({ fail: true }));
  assert.equal(sync.failed, 2);
  const c = rec.sessions[0].cours;
  assert.equal(c[0].date, '2026-12-22', 'Master Hub keeps the new date');
  assert.equal(c[0].cal_sync, 'pending');
  assert.equal(c[2].cal_sync, 'pending');
  assert.equal(c[1].cal_sync, undefined);
  // the admin sees it, the student does not
  const admin = publicSessions(rec.sessions, { withInitial: true })[0].cours;
  assert.equal(admin[0].cal_sync, 'pending');
  const student = publicSessions(rec.sessions)[0].cours;
  assert.equal(student[0].cal_sync, undefined);

  // "Réessayer" on lesson 1 only
  const gcal = fakeGcal();
  const pending = pendingBookings(rec.sessions, { session: 1, cours: 1 });
  assert.deepEqual(pending.map((p) => p.event_id), ['evtA']);
  const results = await syncMovedEvents({ moved: pending, gcal, calendarId: 'dispo' });
  const after = cleanSessions(applySyncFlags(rec.sessions, results));
  assert.deepEqual(gcal.patches.map((p) => [p.id, p.start]), [['evtA', iso('2026-12-22 17:00')]]);
  assert.equal(after[0].cours[0].cal_sync, undefined);
  assert.equal(after[0].cours[2].cal_sync, 'pending', 'still pending until retried');
});

test('no Google configured: changes flagged pending', async () => {
  const { rec } = await adminAction(record(), { action: 'shift', session: 1, cours: 3 }, null);
  assert.equal(rec.sessions[0].cours[2].cal_sync, 'pending');
});

test('reset moves booked lessons back too', async () => {
  const first = await adminAction(record(), { action: 'shift', session: 1, cours: 1 }, fakeGcal());
  const gcal = fakeGcal();
  await adminAction(first.rec, { action: 'reset', session: 1 }, gcal);
  assert.deepEqual(gcal.patches.map((p) => [p.id, p.start]), [['evtA', iso('2026-12-15 17:00')], ['evtC', iso('2026-12-29 17:00')]]);
});

test('student booking that shifts following lessons moves their events', async () => {
  // Lesson 1 not booked yet; lesson 2 (22 Dec) booked. Student books lesson 1 on 23 Dec.
  const rec = record();
  const c = rec.sessions[0].cours;
  c[0] = { n: 1, date: '2026-12-15', heure: '17:00' };
  c[1] = { ...c[1], event_id: 'evtB', booked_by: 'eleve' };
  c[2] = { n: 3, date: c[2].date, heure: '17:00' };
  const events = [];
  for (let i = 0; i < 40; i++) {
    const day = new Date(Date.UTC(2026, 11, 10 + i)).toISOString().slice(0, 10);
    events.push({ id: 'd' + i, summary: 'Dispo cours', start: { dateTime: iso(day + ' 16:00') }, end: { dateTime: iso(day + ' 21:00') }, created: '2026-01-01T00:00:00Z' });
  }
  const patches = [];
  const gcal = {
    async listEvents(cal, { timeMin, timeMax }) {
      const a = Date.parse(timeMin), b = Date.parse(timeMax);
      return events.filter((e) => Date.parse(e.start.dateTime) < b && Date.parse(e.end.dateTime) > a);
    },
    async freeBusy() { return []; },
    async insertEvent(cal, body) { const ev = { ...body, id: 'evtNew', created: '2026-12-09T00:00:00Z' }; events.push(ev); return ev; },
    async patchEvent(cal, id, f) { patches.push([id, f.start.dateTime]); return { id }; },
    async deleteEvent() {},
  };
  let saved;
  const store = { async load() { return { record: structuredClone(rec), history: [] }; }, async commit(r) { saved = r; } };
  const res = await bookLesson({ slug: 'japhet', start: iso('2026-12-23 17:00'), now: at('2026-12-09 12:00'), gcal, store, config: { dispoId: 'dispo', mainId: 'main' } });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.shift_weeks, 1);
  assert.equal(res.calendar_failed, 0);
  assert.deepEqual(patches, [['evtB', iso('2026-12-29 17:00')]]);
  assert.equal(saved.sessions[0].cours[1].date, '2026-12-29');
  assert.equal(saved.sessions[0].cours[0].event_id, 'evtNew');
});

test('movedBookings ignores the lesson being booked', () => {
  const before = record().sessions;
  const after = structuredClone(before);
  after[0].cours[0].date = '2026-12-16';
  assert.equal(movedBookings(before, after).length, 1);
  assert.equal(movedBookings(before, after, { session: 1, cours: 1 }).length, 0);
});
