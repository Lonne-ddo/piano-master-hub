// ─── Keep Google events in step with lesson dates ─────────────────
// When a booked lesson (one with an event_id) gets a new date or time —
// admin "set", "shift" (which moves the following lessons too), "reset",
// or a student booking that shifts the following lessons — its Google
// event is moved (PATCH, same id). If Google fails, the new date stays in
// Master Hub and the lesson is flagged cal_sync: 'pending' (admin shows
// "Agenda non mis à jour" + "Réessayer").

import { BOOKING_TZ, toZonedIso, zonedToUtc } from './tz.js';
import { SLOT_MINUTES } from './booking-slots.js';
import { isIsoDate, isTime } from './sessions.js';

const LESSON_MS = SLOT_MINUTES * 60 * 1000;

// Booked lessons whose date or time differs between two session lists.
// `skip`: { session, cours } already handled (the lesson being booked).
export function movedBookings(before, after, skip = null) {
  const out = [];
  for (const s of after || []) {
    const old = (before || []).find((x) => x.n === s.n);
    for (const c of s.cours) {
      if (!c.event_id) continue;
      if (skip && skip.session === s.n && skip.cours === c.n) continue;
      const o = old && old.cours[c.n - 1];
      if (o && o.date === c.date && o.heure === c.heure) continue;
      out.push({ session: s.n, cours: c.n, event_id: c.event_id, date: c.date, heure: c.heure });
    }
  }
  return out;
}

function eventTimes(c, tz) {
  if (!isIsoDate(c.date) || !isTime(c.heure)) return null; // no exact time: cannot place it
  const [y, mo, d] = c.date.split('-').map(Number);
  const [hh, mm] = c.heure.split(':').map(Number);
  const start = zonedToUtc(y, mo, d, hh, mm, tz);
  return {
    start: { dateTime: toZonedIso(start, tz), timeZone: tz },
    end: { dateTime: toZonedIso(start + LESSON_MS, tz), timeZone: tz },
  };
}

// PATCH each moved event. Never throws: returns [{ session, cours, ok }].
export async function syncMovedEvents({ moved, gcal, calendarId, tz = BOOKING_TZ }) {
  const results = [];
  for (const m of moved) {
    const times = eventTimes(m, tz);
    let ok = false;
    if (gcal && calendarId && times) {
      try {
        await gcal.patchEvent(calendarId, m.event_id, times);
        ok = true;
      } catch (e) {
        console.error('[booking-sync] patch failed:', e && e.message ? e.message : e);
      }
    }
    results.push({ session: m.session, cours: m.cours, ok });
  }
  return results;
}

// Write the outcome on the lessons: pending on failure, cleared on success.
export function applySyncFlags(sessions, results) {
  if (!results.length) return sessions;
  return sessions.map((s) => ({
    ...s,
    cours: s.cours.map((c) => {
      const r = results.find((x) => x.session === s.n && x.cours === c.n);
      if (!r) return c;
      const next = { ...c };
      if (r.ok) delete next.cal_sync;
      else next.cal_sync = 'pending';
      return next;
    }),
  }));
}

// Lessons flagged pending (all, or one given { session, cours }).
export function pendingBookings(sessions, only = null) {
  const out = [];
  for (const s of sessions || []) {
    for (const c of s.cours) {
      if (!c.event_id || c.cal_sync !== 'pending') continue;
      if (only && (only.session !== s.n || only.cours !== c.n)) continue;
      out.push({ session: s.n, cours: c.n, event_id: c.event_id, date: c.date, heure: c.heure });
    }
  }
  return out;
}

// Full step for a session list change: sync, then flags.
// Returns { sessions, synced, failed }.
export async function syncSessions({ before, after, gcal, calendarId, skip = null, tz = BOOKING_TZ }) {
  const moved = movedBookings(before, after, skip);
  const results = await syncMovedEvents({ moved, gcal, calendarId, tz });
  return {
    sessions: applySyncFlags(after, results),
    synced: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
  };
}
