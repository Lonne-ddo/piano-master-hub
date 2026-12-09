// ─── GET /api/booking/status ─────────────────────────────────────
// What the booking screen needs: mode (native | koalendar), whether Google
// is configured, the lesson a booking would go to, the current booking and
// the reference lesson for "ton créneau habituel". No calendar data here.

import { bookingStatus } from '../_lib/booking.js';
import { bookingMode, bookingConfig, kvStore, resolveBookingActor, jsonResponse } from '../_lib/booking-runtime.js';

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const actor = await resolveBookingActor(request, env, url.searchParams.get('eleve'));
  if (!actor.ok) return jsonResponse({ error: actor.error }, actor.status);

  const mode = bookingMode(env);
  const configured = !!bookingConfig(env);
  if (mode !== 'native' || !configured) return jsonResponse({ ok: true, mode, configured });

  try {
    const { record, history } = await kvStore(env, actor.slug).load();
    if (!record) return jsonResponse({ error: 'student_not_found' }, 404);
    return jsonResponse({ ok: true, mode, configured, ...bookingStatus(record, history, Date.now()) });
  } catch (e) {
    console.error('[booking/status]', e && e.message ? e.message : e);
    return jsonResponse({ error: 'kv_error' }, 500);
  }
}
