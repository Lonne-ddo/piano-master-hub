// Booking (step B) — run with: node --test "tests/**/*.test.mjs"
// Fake Google Calendar + fake store: no network, no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bookLesson, bookingStatus, findTarget, movableEventIds } from '../../functions/api/_lib/booking.js';
import { buildIcs, bookingMailContent, createBookingMailer } from '../../functions/api/_lib/booking-mail.js';
import { getGrid } from '../../functions/api/_lib/booking-slots.js';
import { zonedToUtc, toZonedIso } from '../../functions/api/_lib/tz.js';

const HOUR = 3600 * 1000;
function at(s) {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/);
  return zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5]);
}
const iso = (s) => toZonedIso(at(s));
const CONFIG = { dispoId: 'dispo-cal', mainId: 'main-cal' };
const NOW = at('2026-12-09 12:00'); // Wednesday

// In-memory calendar. "Dispo cours" 16:00–21:00 every day of the range.
function fakeCalendar({ from = '2026-12-10', days = 40, busy = [] } = {}) {
  const events = [];
  let clock = 1000;
  let seq = 0;
  const [y, m, d] = from.split('-').map(Number);
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
    events.push({ id: 'dispo' + i, summary: 'Dispo cours', status: 'confirmed', created: new Date(clock++).toISOString(),
      start: { dateTime: iso(day + ' 16:00') }, end: { dateTime: iso(day + ' 21:00') } });
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const log = [];
  return {
    events, log,
    async listEvents(cal, { timeMin, timeMax }) {
      await tick();
      const a = Date.parse(timeMin), b = Date.parse(timeMax);
      return events.filter((e) => Date.parse(e.start.dateTime) < b && Date.parse(e.end.dateTime) > a).map((e) => ({ ...e }));
    },
    async freeBusy() { await tick(); return busy.map(([s, e]) => ({ start: new Date(at(s)).toISOString(), end: new Date(at(e)).toISOString() })); },
    async insertEvent(cal, body) {
      await tick();
      assert.equal(cal, CONFIG.dispoId);
      assert.equal(body.attendees, undefined, 'no guest');
      const ev = { ...body, id: 'evt' + (++seq), status: 'confirmed', created: new Date(clock++).toISOString(), htmlLink: 'https://calendar.google.com/event?eid=x' + seq };
      events.push(ev); log.push(['insert', ev.id]);
      return { ...ev };
    },
    async patchEvent(cal, id, fields) {
      await tick();
      const ev = events.find((e) => e.id === id);
      Object.assign(ev, fields); log.push(['patch', id]);
      return { ...ev };
    },
    async deleteEvent(cal, id) {
      await tick();
      const i = events.findIndex((e) => e.id === id);
      if (i >= 0) events.splice(i, 1);
      log.push(['delete', id]);
    },
  };
}

function weekly(first, heure) {
  const [y, m, d] = first.split('-').map(Number);
  return Array.from({ length: 8 }, (_, k) => ({
    n: k + 1, date: new Date(Date.UTC(y, m - 1, d + 7 * k)).toISOString().slice(0, 10), heure,
  }));
}
function session(n, first, heure) {
  const cours = weekly(first, heure);
  return { n, cours, initial: cours.map((c) => ({ date: c.date, heure: c.heure })) };
}

// Student with session 1 done (Tuesdays 17:00) and session 2 starting 15 Dec.
function japhet() {
  return {
    slug: 'japhet', nom: 'Japhet Test', email: 'eleve@example.com', accompagnement: 'avec_fin',
    sessions: [session(1, '2026-10-20', '17:00'), session(2, '2026-12-15', '17:00')],
  };
}

function memStore(record, history = []) {
  const state = { record: structuredClone(record), history, commits: 0 };
  return {
    state,
    async load() { return { record: structuredClone(state.record), history: state.history }; },
    async commit(rec) { state.commits++; state.record = structuredClone(rec); },
  };
}

function book(store, gcal, start, extra = {}) {
  return bookLesson({ slug: 'japhet', start, now: NOW, gcal, store, config: CONFIG, by: 'eleve', ...extra });
}

test('targets the next lesson not yet passed', () => {
  const t = findTarget(japhet(), [], NOW);
  assert.deepEqual(t, { kind: 'cours', session: 2, cours: 1 });
});

test('books a slot: event without guest, lesson updated, event id kept', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  const res = await book(store, gcal, iso('2026-12-15 17:30'));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.shift_weeks, 0);
  const ev = gcal.events.find((e) => e.id === res.event_id);
  assert.equal(ev.summary, 'Cours — Japhet');
  assert.equal(ev.extendedProperties.private.slug, 'japhet');
  const c = store.state.record.sessions[1].cours[0];
  assert.equal(c.date, '2026-12-15');
  assert.equal(c.heure, '17:30');
  assert.equal(c.event_id, res.event_id);
  assert.equal(c.booked_by, 'eleve');
  assert.match(c.event_link, /^https:\/\//);
  // following lessons untouched
  assert.equal(store.state.record.sessions[1].cours[1].date, '2026-12-22');
});

test('two students on the same slot at the same time: only one succeeds', async () => {
  const gcal = fakeCalendar();
  const a = memStore(japhet());
  const b = memStore({ ...japhet(), slug: 'tara', nom: 'Tara' });
  const [ra, rb] = await Promise.all([
    book(a, gcal, iso('2026-12-15 17:00')),
    bookLesson({ slug: 'tara', start: iso('2026-12-15 17:00'), now: NOW, gcal, store: b, config: CONFIG }),
  ]);
  const oks = [ra, rb].filter((r) => r.ok);
  assert.equal(oks.length, 1, JSON.stringify([ra, rb]));
  const loser = [ra, rb].find((r) => !r.ok);
  assert.equal(loser.error, 'slot_taken');
  const lessons = gcal.events.filter((e) => e.extendedProperties && e.extendedProperties.private.mh === 'booking');
  assert.equal(lessons.length, 1, 'the loser deleted its event');
  assert.deepEqual(gcal.log.map((l) => l[0]).sort(), ['delete', 'insert', 'insert'], 'both wrote, the later stepped back');
  assert.equal(a.state.commits + b.state.commits, 1, 'only the winner saved');
});

test('overlapping slot (30 min later) of a booked one is refused', async () => {
  const gcal = fakeCalendar();
  assert.equal((await book(memStore(japhet()), gcal, iso('2026-12-15 17:00'))).ok, true);
  const other = await bookLesson({ slug: 'tara', start: iso('2026-12-15 17:30'), now: NOW, gcal,
    store: memStore({ ...japhet(), slug: 'tara', nom: 'Tara' }), config: CONFIG });
  assert.equal(other.error, 'slot_taken');
});

test('slot busy in the main calendar is refused', async () => {
  const gcal = fakeCalendar({ busy: [['2026-12-15 18:00', '2026-12-15 19:00']] });
  const res = await book(memStore(japhet()), gcal, iso('2026-12-15 17:00'));
  assert.equal(res.error, 'slot_taken');
});

test('refused under 24 h', async () => {
  const gcal = fakeCalendar();
  const start = toZonedIso(NOW + 23 * HOUR);
  const res = await book(memStore(japhet()), gcal, start);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'too_soon');
});

test('change: PATCH of the same event, sequence +1', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  const first = await book(store, gcal, iso('2026-12-15 17:00'));
  // Moving 30 min later must work although it overlaps its own old time.
  const second = await book(store, gcal, iso('2026-12-15 17:30'));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.changing, true);
  assert.equal(second.event_id, first.event_id);
  assert.deepEqual(gcal.log.map((l) => l[0]), ['insert', 'patch']);
  const ev = gcal.events.find((e) => e.id === first.event_id);
  assert.equal(ev.start.dateTime, iso('2026-12-15 17:30'));
  const c = store.state.record.sessions[1].cours[0];
  assert.equal(c.heure, '17:30');
  assert.equal(c.ics_seq, 1);
});

test('change refused less than 24 h before the booked lesson', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  await book(store, gcal, iso('2026-12-15 17:00'));
  const late = at('2026-12-14 20:00');
  const res = await bookLesson({ slug: 'japhet', start: iso('2026-12-17 17:00'), now: late, gcal, store, config: CONFIG });
  assert.equal(res.error, 'too_late_to_change');
});

test('booking after the next lesson date: dry run warns, booking shifts by a week', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  const dry = await book(store, gcal, iso('2026-12-23 17:00'), { dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.shift_weeks, 1);
  assert.equal(gcal.log.length, 0, 'dry run writes nothing');
  assert.equal(store.state.commits, 0);
  const res = await book(store, gcal, iso('2026-12-23 17:00'));
  assert.equal(res.ok, true);
  const dates = store.state.record.sessions[1].cours.map((c) => c.date);
  assert.deepEqual(dates.slice(0, 3), ['2026-12-23', '2026-12-29', '2027-01-05']);
});

test('sans fin student (Tara): stored on prochaine_reservation', async () => {
  const gcal = fakeCalendar();
  const store = memStore({ slug: 'tara', nom: 'Tara', accompagnement: 'sans_fin' });
  const res = await bookLesson({ slug: 'tara', start: iso('2026-12-16 18:00'), now: NOW, gcal, store, config: CONFIG });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(res.target, { kind: 'reservation' });
  const r = store.state.record.prochaine_reservation;
  assert.equal(r.event_id, res.event_id);
  assert.equal(r.start, iso('2026-12-16 18:00'));
  const st = bookingStatus(store.state.record, [], NOW);
  assert.equal(st.booked, true);
  assert.equal(st.reference, null, 'changing the only booking: no habit yet');
  // change = patch of the same event
  const moved = await bookLesson({ slug: 'tara', start: iso('2026-12-17 18:00'), now: NOW, gcal, store, config: CONFIG });
  assert.equal(moved.event_id, res.event_id);
  assert.equal(moved.changing, true);
});

test('status: reference = last lesson done or booked; none without history', () => {
  const st = bookingStatus(japhet(), [], NOW);
  assert.equal(st.reference, iso('2026-12-08 17:00'));
  assert.deepEqual(st.target, { kind: 'cours', session: 2, cours: 1, total: 8 });
  assert.equal(st.booked, false);
  const fresh = bookingStatus({ slug: 'x', accompagnement: 'sans_fin' }, [], NOW);
  assert.equal(fresh.reference, null);
});

test('slots grid: own booking ignored only for its owner', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  const res = await book(store, gcal, iso('2026-12-15 17:00'));
  const ignore = movableEventIds(store.state.record, [], NOW);
  assert.deepEqual(ignore, [res.event_id]);
  const args = { gcal, dispoCalendarId: 'd', mainCalendarId: 'm', from: at('2026-12-15 00:00'), to: at('2026-12-16 00:00'), now: NOW };
  const others = await getGrid(args);
  assert.ok(!others.slots.some((s) => s.start === iso('2026-12-15 17:30')));
  assert.ok(others.taken.some((s) => s.start === iso('2026-12-15 17:30')));
  const mine = await getGrid({ ...args, ignoreEventIds: ignore });
  assert.ok(mine.slots.some((s) => s.start === iso('2026-12-15 17:30')));
  // never a title or description in the grid
  assert.ok([...others.slots, ...others.taken].every((s) => Object.keys(s).join() === 'start,end'));
});

test('.ics: same UID, sequence, UTC times', () => {
  const ics = buildIcs({ eventId: 'evt1', seq: 2, startMs: at('2026-12-15 17:00'), endMs: at('2026-12-15 18:30'), now: NOW, summary: 'Cours de piano' });
  assert.match(ics, /UID:evt1@masterhub\r\n/);
  assert.match(ics, /SEQUENCE:2\r\n/);
  assert.match(ics, /DTSTART:20261215T220000Z\r\n/);
  assert.match(ics, /DTEND:20261215T233000Z\r\n/);
  assert.ok(!/ATTENDEE|ORGANIZER/.test(ics));
});

test('mail for a student in Europe/Paris: local time + Montréal time, Bcc from env', async () => {
  const c = bookingMailContent({ name: 'Japhet', startMs: at('2026-12-15 17:00'), endMs: at('2026-12-15 18:30'), studentTz: 'Europe/Paris', moving: false, shiftWeeks: 1 });
  assert.equal(c.when, 'mardi 15 décembre · 23 h 00 – 0 h 30');
  assert.equal(c.montreal, 'Heure de Montréal : mardi 15 décembre · 17 h 00');
  assert.match(c.html, /décalés d(e|')? ?une semaine/);
  let sent;
  const mailer = createBookingMailer({ RESEND_API_KEY: 'k', BOOKING_BCC: 'coach@example.com' }, {
    fetchImpl: async (url, init) => { sent = JSON.parse(init.body); return { ok: true }; },
  });
  const r = await mailer({ record: { email: 'Eleve@Example.com' }, name: 'Japhet', startMs: at('2026-12-15 17:00'), endMs: at('2026-12-15 18:30'), studentTz: 'Europe/Paris', eventId: 'evt1', seq: 0 });
  assert.equal(r.ok, true);
  assert.deepEqual(sent.to, ['eleve@example.com']);
  assert.deepEqual(sent.bcc, ['coach@example.com']);
  assert.equal(sent.attachments[0].filename, 'cours.ics');
  assert.equal(createBookingMailer({}), null, 'no key → no mail');
});

test('mail failure does not cancel the booking', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  const res = await book(store, gcal, iso('2026-12-15 17:00'), { mailer: async () => { throw new Error('down'); } });
  assert.equal(res.ok, true);
  assert.equal(res.mail, false);
});

test('changing a booked lesson: habit comes from the lesson before', async () => {
  const gcal = fakeCalendar();
  const store = memStore(japhet());
  await book(store, gcal, iso('2026-12-16 18:00'));
  const st = bookingStatus(store.state.record, [], NOW);
  assert.equal(st.booked, true);
  assert.equal(st.booked_start, iso('2026-12-16 18:00'));
  assert.equal(st.reference, iso('2026-12-08 17:00'));
});

test('fuseau set in the admin wins over the browser zone (status + mail)', async () => {
  const paris = { ...japhet(), fuseau: 'Europe/Paris' };
  assert.equal(bookingStatus(paris, [], NOW).tz, 'Europe/Paris');
  assert.equal(bookingStatus(japhet(), [], NOW).tz, null, 'no fuseau → browser zone');
  assert.equal(bookingStatus({ ...japhet(), fuseau: 'Nowhere/Zone' }, [], NOW).tz, null);

  let seen;
  const mailer = async (m) => { seen = m.studentTz; return { ok: true }; };
  await book(memStore(paris), fakeCalendar(), iso('2026-12-15 17:00'), { mailer, studentTz: 'America/Toronto' });
  assert.equal(seen, 'Europe/Paris');
  await book(memStore(japhet()), fakeCalendar(), iso('2026-12-15 17:00'), { mailer, studentTz: 'America/Vancouver' });
  assert.equal(seen, 'America/Vancouver', 'no fuseau → browser zone sent by the page');
});
