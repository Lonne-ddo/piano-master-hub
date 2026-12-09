// ─── POST /api/booking/book ──────────────────────────────────────
// Body: { start: ISO with offset, session?, cours?, dryRun?, tz? (browser zone) }
// Books (or moves) the next lesson on Google Calendar ("Cours — <Prénom>",
// no guest), updates the lesson date (following lessons shifted by whole
// weeks if needed), stores the event id and mails a .ics to the student.
// dryRun: only checks and tells what would happen (shift_weeks), no write.
// Errors (409): slot_taken, too_soon, too_late_to_change, before_previous_cours,
// would_overlap_next_session, cours_passed. 503: booking_not_configured.

import { bookLesson } from '../_lib/booking.js';
import { createGcalClient } from '../_lib/gcal.js';
import { createBookingMailer, isValidTimeZone } from '../_lib/booking-mail.js';
import { consumeRateLimit } from '../_lib/rate-limit.js';
import { bookingMode, bookingConfig, kvStore, kvLock, resolveBookingActor, jsonResponse } from '../_lib/booking-runtime.js';

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch (e) { return jsonResponse({ error: 'bad_json' }, 400); }
  if (!body || typeof body !== 'object') return jsonResponse({ error: 'bad_json' }, 400);

  const actor = await resolveBookingActor(request, env, body.eleve);
  if (!actor.ok) return jsonResponse({ error: actor.error }, actor.status);

  if (bookingMode(env) !== 'native') return jsonResponse({ error: 'booking_disabled' }, 403);
  const config = bookingConfig(env);
  if (!config) return jsonResponse({ error: 'booking_not_configured' }, 503);

  if (!body.dryRun) {
    const rl = await consumeRateLimit(env, 'booking', actor.slug, 10, 3600).catch(() => ({ limited: false }));
    if (rl.limited) return jsonResponse({ error: 'too_many_requests' }, 429);
  }

  try {
    const res = await bookLesson({
      slug: actor.slug,
      start: body.start,
      session: body.session,
      cours: body.cours,
      dryRun: body.dryRun === true,
      by: actor.by,
      studentTz: isValidTimeZone(body.tz) ? body.tz : undefined,
      now: Date.now(),
      gcal: createGcalClient(env),
      store: kvStore(env, actor.slug),
      lock: kvLock(env),
      mailer: createBookingMailer(env),
      config,
    });
    if (!res.ok) return jsonResponse({ error: res.error }, res.status);
    return jsonResponse(res);
  } catch (e) {
    console.error('[booking/book] failed:', e && e.message ? e.message : e);
    return jsonResponse({ error: 'calendar_unavailable' }, 502);
  }
}
