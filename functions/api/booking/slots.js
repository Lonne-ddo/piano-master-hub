// ─── GET /api/booking/slots?from=&to= ────────────────────────────
// Free 90-minute lesson slots, read from Google Calendar.
// Auth: any logged-in student, or the admin. Range: 21 days max.
// `from` / `to`: "YYYY-MM-DD" (Montréal day, `to` inclusive) or ISO date-time.
// Response: { ok, timeZone, slots: [{ start, end }], taken: [{ start, end }] },
// ISO with offset (America/Toronto). `taken` = blocks inside opening hours
// that are not free, shown crossed out. Never any title, place or description.
// Secrets: GOOGLE_SA_JSON, GCAL_DISPO_ID, GCAL_MAIN_ID, optional GCAL_AVAIL_ID
// (dedicated calendar of opening windows, see _lib/booking-slots.js).

import { requireAnySessionOrAdmin } from '../_lib/session.js';
import { createGcalClient } from '../_lib/gcal.js';
import { getGrid, parseRange } from '../_lib/booking-slots.js';
import { BOOKING_TZ } from '../_lib/tz.js';
import { movableEventIds } from '../_lib/booking.js';
import { kvStore } from '../_lib/booking-runtime.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAnySessionOrAdmin(request, env);
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  if (!env.GOOGLE_SA_JSON || !env.GCAL_DISPO_ID || !env.GCAL_MAIN_ID) {
    return jsonResponse({ error: 'booking_not_configured' }, 503);
  }

  const url = new URL(request.url);
  const now = Date.now();
  const range = parseRange(url.searchParams.get('from'), url.searchParams.get('to'), now);
  if (range.error) return jsonResponse({ error: range.error }, 400);

  // A student's own upcoming lesson does not block its neighbours: moving it
  // by 30 min must stay possible.
  let ignoreEventIds = [];
  if (auth.role === 'eleve' && auth.session && auth.session.slug) {
    try {
      const { record, history } = await kvStore(env, auth.session.slug).load();
      if (record) ignoreEventIds = movableEventIds(record, history, now);
    } catch (e) { /* no record: nothing to ignore */ }
  }

  try {
    const grid = await getGrid({
      ignoreEventIds,
      gcal: createGcalClient(env),
      dispoCalendarId: env.GCAL_DISPO_ID,
      mainCalendarId: env.GCAL_MAIN_ID,
      availCalendarId: env.GCAL_AVAIL_ID || null,
      from: range.from,
      to: range.to,
      now,
    });
    return jsonResponse({ ok: true, timeZone: BOOKING_TZ, slots: grid.slots, taken: grid.taken });
  } catch (e) {
    // Detail stays in the logs: Google errors may name the calendars.
    console.error('[booking/slots] google read failed:', e && e.message ? e.message : e);
    return jsonResponse({ error: 'calendar_unavailable' }, 502);
  }
}
