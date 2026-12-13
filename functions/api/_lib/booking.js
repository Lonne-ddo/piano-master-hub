// ─── Native booking: plan, Google event, persistence ─────────────
// Pure planning + an orchestrator with injected dependencies, so the whole
// flow runs in tests with a fake calendar and a fake store:
//   gcal   : createGcalClient(env) or a fake (listEvents, freeBusy,
//            insertEvent, patchEvent, deleteEvent)
//   store  : { load() → { record, history }, commit(record, history) }
//   lock   : { acquire(key) → bool, release(key) } (optional)
//   mailer : async (mail) => ({ ok }) (optional)
//
// A booking targets a lesson ("cours") of a session — by default the next
// lesson not yet passed — or, for students without sessions (sans fin) or
// without an upcoming lesson, a "prochaine réservation" on the record.
// Moving a booking PATCHes the same Google event; forbidden < 24 h before.

import {
  COURS_PER_SESSION, addDays, daysBetween, effectiveSessions, applySessionAction,
  currentSession, isIsoDate, isTime,
} from './sessions.js';
import { getGrid, SLOT_MINUTES, LEAD_HOURS } from './booking-slots.js';
import { BOOKING_TZ, zonedParts, zonedToUtc, toZonedIso, zonedDate, isValidTimeZone } from './tz.js';
import { syncSessions } from './booking-sync.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const LESSON_MS = SLOT_MINUTES * MIN;

function pad(n) { return String(n).padStart(2, '0'); }
function fail(error, status = 409, extra = {}) { return { ok: false, status, error, ...extra }; }

// Montréal date + "HH:MM" → ms. Without a time: end of that day.
export function coursStartMs(c, tz = BOOKING_TZ) {
  if (!c || !isIsoDate(c.date)) return null;
  const [y, m, d] = c.date.split('-').map(Number);
  if (isTime(c.heure)) {
    const [hh, mm] = c.heure.split(':').map(Number);
    return zonedToUtc(y, m, d, hh, mm, tz);
  }
  return zonedToUtc(y, m, d, 23, 59, tz);
}

// ms → { date: "YYYY-MM-DD", heure: "HH:MM" } in Montréal.
export function wallClock(ms, tz = BOOKING_TZ) {
  const p = zonedParts(ms, tz);
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, heure: `${pad(p.hour)}:${pad(p.minute)}` };
}

export function firstName(record, slug) {
  const nom = String((record && record.nom) || '').trim();
  const first = nom.split(/\s+/)[0];
  return first || (slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : 'Élève');
}

// Which lesson does a booking go to?
// { kind: 'cours', session, cours } or { kind: 'reservation' }.
export function findTarget(record, history, now, { session, cours } = {}, tz = BOOKING_TZ) {
  const sessions = effectiveSessions(record, history);
  if (!sessions.length) return { kind: 'reservation' };

  if (session !== undefined || cours !== undefined) {
    const s = sessions.find((x) => x.n === Number(session));
    const k = Number(cours);
    if (!s || !Number.isInteger(k) || k < 1 || k > COURS_PER_SESSION) return { error: 'cours_not_found' };
    const c = s.cours[k - 1];
    const start = coursStartMs(c, tz);
    if (start !== null && start <= now) return { error: 'cours_passed' };
    return { kind: 'cours', session: s.n, cours: k };
  }

  const today = zonedDate(now, tz);
  const cur = currentSession(sessions, today);
  const ordered = [cur, ...sessions.filter((s) => s.n > cur.n)];
  for (const s of ordered) {
    for (const c of s.cours) {
      const start = coursStartMs(c, tz);
      // Undated lesson (derived session): the next one to plan.
      if (start === null || start > now) return { kind: 'cours', session: s.n, cours: c.n };
    }
  }
  return { kind: 'reservation' };
}

// Current booking (event + start) held by the target, if any.
export function currentBooking(record, history, target, tz = BOOKING_TZ) {
  if (target.kind === 'reservation') {
    const r = record && record.prochaine_reservation;
    if (r && typeof r.event_id === 'string' && Date.parse(r.start)) {
      return { event_id: r.event_id, start: Date.parse(r.start), ics_seq: r.ics_seq || 0 };
    }
    return null;
  }
  const s = effectiveSessions(record, history).find((x) => x.n === target.session);
  const c = s && s.cours[target.cours - 1];
  if (!c || !c.event_id) return null;
  return { event_id: c.event_id, start: coursStartMs(c, tz), ics_seq: c.ics_seq || 0 };
}

// Last lesson booked or done (its start, ms): anchor of "ton créneau habituel".
// `exclude`: the booking being changed ({ session, cours } or 'reservation'),
// so the habit is read from the lesson before it.
export function referenceLesson(record, history, now, tz = BOOKING_TZ, exclude = null) {
  let best = null;
  const consider = (ms) => { if (ms !== null && Number.isFinite(ms) && (best === null || ms > best)) best = ms; };
  for (const s of effectiveSessions(record, history)) {
    for (const c of s.cours) {
      if (!isTime(c.heure)) continue; // time unknown: no habit
      if (exclude && exclude.session === s.n && exclude.cours === c.n) continue;
      const start = coursStartMs(c, tz);
      if (start === null) continue;
      if (start <= now || c.event_id) consider(start);
    }
  }
  const keys = exclude === 'reservation' ? ['derniere_reservation'] : ['prochaine_reservation', 'derniere_reservation'];
  for (const key of keys) {
    const r = record && record[key];
    if (r && r.start) consider(Date.parse(r.start));
  }
  return best;
}

// New sessions for a lesson moved to `startMs`. If the new date reaches the
// next lesson, that lesson and the following ones move by whole weeks
// (existing "shift" logic). Returns { ok, sessions, shiftWeeks } or a failure.
export function planSessions(record, history, target, startMs, tz = BOOKING_TZ) {
  const { date, heure } = wallClock(startMs, tz);
  let rec = { ...record };
  const sessions = effectiveSessions(rec, history);
  const sess = sessions.find((s) => s.n === target.session);
  if (!sess) return fail('cours_not_found', 404);
  const k = target.cours;

  const prev = k > 1 ? sess.cours[k - 2] : null;
  if (prev && prev.date && date <= prev.date) return fail('before_previous_cours');

  let shiftWeeks = 0;
  const next = k < COURS_PER_SESSION ? sess.cours[k] : null;
  if (next && next.date && next.date <= date) {
    shiftWeeks = Math.floor(daysBetween(next.date, date) / 7) + 1;
    for (let i = 0; i < shiftWeeks; i++) {
      const r = applySessionAction(rec, history, { action: 'shift', session: sess.n, cours: k + 1 });
      if (!r.ok) return fail('would_overlap_next_session');
      rec = { ...rec, sessions: r.sessions };
    }
  }
  const set = applySessionAction(rec, history, { action: 'set', session: sess.n, cours: k, date, heure });
  if (!set.ok) return fail(/chevaucher/.test(set.error) ? 'would_overlap_next_session' : 'order');
  return { ok: true, sessions: set.sessions, shiftWeeks, date, heure };
}

function lessonEvent({ startMs, name, slug, target, tz }) {
  return {
    summary: `Cours — ${name}`,
    start: { dateTime: toZonedIso(startMs, tz), timeZone: tz },
    end: { dateTime: toZonedIso(startMs + LESSON_MS, tz), timeZone: tz },
    extendedProperties: {
      private: {
        mh: 'booking',
        slug,
        session: target.kind === 'cours' ? String(target.session) : '',
        cours: target.kind === 'cours' ? String(target.cours) : '',
      },
    },
  };
}

function overlaps(ev, s, e) {
  const a = Date.parse(ev && ev.start && ev.start.dateTime);
  const b = Date.parse(ev && ev.end && ev.end.dateTime);
  return Number.isFinite(a) && Number.isFinite(b) && a < e && b > s;
}

function isDispo(ev) {
  return String((ev && ev.summary) || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase() === 'dispo cours';
}

// After writing our event, is the slot still ours? Google is the referee:
// among overlapping lesson events the oldest (created, then id) wins; any
// other blocking event (added meanwhile) also makes us step back.
async function slotStillOurs(gcal, calendarId, ourId, startMs) {
  const endMs = startMs + LESSON_MS;
  const events = await gcal.listEvents(calendarId, {
    timeMin: new Date(startMs - HOUR).toISOString(),
    timeMax: new Date(endMs + HOUR).toISOString(),
  });
  const ours = events.find((ev) => ev.id === ourId);
  const rank = (ev) => [Date.parse(ev.created) || 0, String(ev.id)];
  const before = (a, b) => (a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1]);
  for (const ev of events) {
    if (!ev || ev.id === ourId || ev.status === 'cancelled' || isDispo(ev)) continue;
    if (!overlaps(ev, startMs, endMs)) continue;
    const isLesson = ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private.mh === 'booking';
    if (!isLesson || !ours || before(rank(ev), rank(ours))) return false;
  }
  return true;
}

// ── Orchestrator ─────────────────────────────────────────────────
// opts: { slug, start (ISO), session?, cours?, dryRun?, by: 'eleve'|'admin',
//         studentTz?, now, gcal, store, lock?, mailer?, config: { dispoId, mainId } }
// Returns { ok: true, ... } or { ok: false, status, error }.
export async function bookLesson(opts) {
  const { slug, now, gcal, store, lock, mailer, config } = opts;
  const tz = BOOKING_TZ;
  const startMs = Date.parse(opts.start);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(String(opts.start || '')) || !Number.isFinite(startMs)) {
    return fail('bad_start', 400);
  }

  const { record, history } = await store.load();
  if (!record) return fail('student_not_found', 404);

  const target = findTarget(record, history, now, { session: opts.session, cours: opts.cours }, tz);
  if (target.error) return fail(target.error, target.error === 'cours_not_found' ? 404 : 409);
  const existing = currentBooking(record, history, target, tz);
  const moving = !!(existing && existing.start > now);
  if (moving && existing.start - now < LEAD_HOURS * HOUR) return fail('too_late_to_change');
  if (startMs - now < LEAD_HOURS * HOUR) return fail('too_soon');

  // The slot must be free right now (own event ignored when moving).
  const grid = await getGrid({
    gcal, dispoCalendarId: config.dispoId, mainCalendarId: config.mainId, availCalendarId: config.availId || null,
    from: startMs, to: startMs + LESSON_MS, now, tz,
    ignoreEventIds: moving ? [existing.event_id] : [],
  });
  const startIso = toZonedIso(startMs, tz);
  if (!grid.slots.some((s) => s.start === startIso)) return fail('slot_taken');

  let plan = { shiftWeeks: 0 };
  if (target.kind === 'cours') {
    plan = planSessions(record, history, target, startMs, tz);
    if (!plan.ok) return plan;
  }

  const summary = {
    start: startIso,
    end: toZonedIso(startMs + LESSON_MS, tz),
    target: target.kind === 'cours' ? { kind: 'cours', session: target.session, cours: target.cours } : { kind: 'reservation' },
    shift_weeks: plan.shiftWeeks,
    changing: moving,
  };
  if (opts.dryRun) return { ok: true, dry_run: true, ...summary };

  const lockKey = 'booking-lock:' + startMs;
  if (lock && !(await lock.acquire(lockKey))) return fail('slot_taken');
  try {
    const name = firstName(record, slug);
    const body = lessonEvent({ startMs, name, slug, target, tz });
    let event;
    if (moving) {
      event = await gcal.patchEvent(config.dispoId, existing.event_id, { start: body.start, end: body.end, extendedProperties: body.extendedProperties });
    } else {
      event = await gcal.insertEvent(config.dispoId, body);
    }

    const rollback = async () => {
      try {
        if (moving) {
          await gcal.patchEvent(config.dispoId, existing.event_id, {
            start: { dateTime: toZonedIso(existing.start, tz), timeZone: tz },
            end: { dateTime: toZonedIso(existing.start + LESSON_MS, tz), timeZone: tz },
          });
        } else {
          await gcal.deleteEvent(config.dispoId, event.id);
        }
      } catch (e) { /* best effort: logged by the caller */ }
    };

    if (!(await slotStillOurs(gcal, config.dispoId, event.id, startMs))) {
      await rollback();
      return fail('slot_taken');
    }

    // Persist on the lesson (or on the record for "prochaine réservation").
    const seq = moving ? (existing.ics_seq || 0) + 1 : 0;
    const booking = {
      event_id: event.id,
      ...(event.htmlLink ? { event_link: event.htmlLink } : {}),
      booked_by: opts.by === 'admin' ? 'admin' : 'eleve',
      booked_at: new Date(now).toISOString(),
      ics_seq: seq,
    };
    let updated;
    let moved = { synced: 0, failed: 0 };
    if (target.kind === 'cours') {
      let sessions = plan.sessions.map((s) => s.n !== target.session ? s : {
        ...s,
        cours: s.cours.map((c) => {
          if (c.n !== target.cours) return c;
          const next = { ...c, ...booking };
          delete next.cal_sync; // just written to Google
          return next;
        }),
      });
      // Following lessons shifted by this booking: move their events too.
      if (plan.shiftWeeks > 0) {
        moved = await syncSessions({
          before: effectiveSessions(record, history), after: sessions,
          gcal, calendarId: config.dispoId, skip: { session: target.session, cours: target.cours }, tz,
        });
        sessions = moved.sessions;
      }
      updated = { ...record, sessions };
    } else {
      updated = { ...record };
      const prevRes = record.prochaine_reservation;
      if (prevRes && !moving && prevRes.start) updated.derniere_reservation = { start: prevRes.start };
      updated.prochaine_reservation = { start: summary.start, end: summary.end, ...booking };
    }
    try {
      await store.commit(updated, history);
    } catch (e) {
      await rollback();
      return fail('save_failed', 500);
    }

    let mail = { ok: false, skipped: true };
    if (mailer) {
      try {
        mail = await mailer({
          record, slug, name, startMs, endMs: startMs + LESSON_MS, studentTz: studentZone(record, opts.studentTz),
          eventId: event.id, seq, moving, target: summary.target, shiftWeeks: plan.shiftWeeks,
        });
      } catch (e) { mail = { ok: false }; }
    }
    return { ok: true, ...summary, event_id: event.id, mail: !!(mail && mail.ok), calendar_failed: moved.failed };
  } finally {
    if (lock) { try { await lock.release(lockKey); } catch (e) { /* expires anyway */ } }
  }
}

// ── Status for the booking screen ────────────────────────────────
// Zone shown to the student: the « fuseau » set in the admin wins over the browser.
export function studentZone(record, browserTz) {
  if (record && isValidTimeZone(record.fuseau)) return record.fuseau;
  return isValidTimeZone(browserTz) ? browserTz : undefined;
}

export function bookingStatus(record, history, now, tz = BOOKING_TZ) {
  const target = findTarget(record, history, now, {}, tz);
  const existing = target.error ? null : currentBooking(record, history, target, tz);
  const booked = !!(existing && existing.start > now);
  const sessions = effectiveSessions(record, history);
  const exclude = !booked ? null : (target.kind === 'cours' ? { session: target.session, cours: target.cours } : 'reservation');
  const ref = referenceLesson(record, history, now, tz, exclude);
  return {
    target: target.kind === 'cours'
      ? { kind: 'cours', session: target.session, cours: target.cours, total: COURS_PER_SESSION }
      : { kind: 'reservation' },
    booked,
    booked_start: booked ? toZonedIso(existing.start, tz) : null,
    can_change: !booked || existing.start - now >= LEAD_HOURS * HOUR,
    reference: ref !== null ? toZonedIso(ref, tz) : null,
    has_sessions: sessions.length > 0,
    tz: isValidTimeZone(record.fuseau) ? record.fuseau : null,
  };
}

// Event id of the upcoming booking that a new choice would move (if any).
export function movableEventIds(record, history, now, tz = BOOKING_TZ) {
  const target = findTarget(record, history, now, {}, tz);
  if (target.error) return [];
  const b = currentBooking(record, history, target, tz);
  return b && b.start > now ? [b.event_id] : [];
}

export { addDays, LESSON_MS };
