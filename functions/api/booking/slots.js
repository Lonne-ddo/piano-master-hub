// ─── GET /api/booking/slots?from=&to= ────────────────────────────
// Free 90-minute lesson slots, read from Google Calendar.
// Auth: any logged-in student, or the admin. Range: 21 days max.
// `from` / `to`: "YYYY-MM-DD" (Montréal day, `to` inclusive) or ISO date-time.
// Response: { ok, timeZone, slots: [{ start, end }] }, ISO with offset
// (America/Toronto). Never any title, place or description.
// Secrets: GOOGLE_SA_JSON, GCAL_DISPO_ID, GCAL_MAIN_ID.

import { requireAnySessionOrAdmin } from '../_lib/session.js';
import { createGcalClient } from '../_lib/gcal.js';
import { getSlots, parseRange } from '../_lib/booking-slots.js';
import { BOOKING_TZ } from '../_lib/tz.js';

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

  try {
    const slots = await getSlots({
      gcal: createGcalClient(env),
      dispoCalendarId: env.GCAL_DISPO_ID,
      mainCalendarId: env.GCAL_MAIN_ID,
      from: range.from,
      to: range.to,
      now,
    });
    return jsonResponse({ ok: true, timeZone: BOOKING_TZ, slots });
  } catch (e) {
    // Detail stays in the logs: Google errors may name the calendars.
    console.error('[booking/slots] google read failed:', e && e.message ? e.message : e);
    return jsonResponse({ error: 'calendar_unavailable' }, 502);
  }
}
