// ─── Booking confirmation mail (.ics attached, sent with Resend) ──
// The .ics keeps the same UID for a lesson; SEQUENCE grows on every change,
// so calendar apps update the existing entry instead of adding a new one.
// Recipient: the student's login email. Blind copy: env BOOKING_BCC.

import { BOOKING_TZ } from './tz.js';

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

function parts(ms, tz) {
  const out = {};
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== 'literal') out[p.type] = p.value;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(out.weekday);
  return { wd, y: +out.year, m: +out.month, d: +out.day, hh: out.hour, mm: out.minute };
}

export function frenchTime(ms, tz) {
  const p = parts(ms, tz);
  return `${Number(p.hh)} h ${p.mm}`;
}

export function frenchDate(ms, tz) {
  const p = parts(ms, tz);
  return `${DAYS[p.wd]} ${p.d} ${MONTHS[p.m - 1]}`;
}

function icsStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function icsEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

export function buildIcs({ eventId, seq = 0, startMs, endMs, now, summary = 'Cours de piano', description = '' }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Master Hub//Booking//FR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${eventId}@masterhub`,
    `SEQUENCE:${seq}`,
    `DTSTAMP:${icsStamp(now)}`,
    `DTSTART:${icsStamp(startMs)}`,
    `DTEND:${icsStamp(endMs)}`,
    `SUMMARY:${icsEscape(summary)}`,
    ...(description ? [`DESCRIPTION:${icsEscape(description)}`] : []),
    'STATUS:CONFIRMED',
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsEscape(summary)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.join('\r\n') + '\r\n';
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Text of the mail, in the student's time zone (Montréal time added if different).
export function bookingMailContent({ name, startMs, endMs, studentTz, moving, shiftWeeks }) {
  const tz = isValidTimeZone(studentTz) ? studentTz : BOOKING_TZ;
  const when = `${frenchDate(startMs, tz)} · ${frenchTime(startMs, tz)} – ${frenchTime(endMs, tz)}`;
  const sameClock = frenchDate(startMs, tz) === frenchDate(startMs, BOOKING_TZ)
    && frenchTime(startMs, tz) === frenchTime(startMs, BOOKING_TZ);
  const montreal = sameClock ? '' : `Heure de Montréal : ${frenchDate(startMs, BOOKING_TZ)} · ${frenchTime(startMs, BOOKING_TZ)}`;
  const subject = moving ? `Cours déplacé : ${when}` : `Cours réservé : ${when}`;
  const shift = shiftWeeks > 0
    ? `Tes cours suivants ont été décalés de ${shiftWeeks === 1 ? 'une semaine' : shiftWeeks + ' semaines'}.`
    : '';
  const html = `<!doctype html><html lang="fr"><body style="margin:0;background:#0E0E16;font-family:Helvetica,Arial,sans-serif;color:#ECEAF4">
<div style="max-width:480px;margin:0 auto;padding:28px 22px">
<p style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#A6A3B8;margin:0 0 10px">Master Hub</p>
<h1 style="font-family:Georgia,serif;font-size:26px;margin:0 0 16px;color:#ECEAF4">${moving ? 'Ton cours est déplacé' : "C'est réservé"}, ${escapeHtml(name)}</h1>
<p style="font-size:17px;font-weight:700;margin:0 0 6px;color:#E8B04A">${escapeHtml(when)}</p>
${montreal ? `<p style="font-size:13px;color:#A6A3B8;margin:0 0 12px">${escapeHtml(montreal)}</p>` : ''}
<p style="font-size:14px;line-height:1.6;color:#D9D6E6;margin:14px 0">1 h 30 de cours en visio. L'invitation pour ton agenda est jointe à ce mail.</p>
${shift ? `<p style="font-size:14px;line-height:1.6;color:#D9D6E6;margin:0 0 14px">${escapeHtml(shift)}</p>` : ''}
<p style="font-size:13px;line-height:1.6;color:#A6A3B8;margin:0">Tu peux changer de créneau depuis ton espace jusqu'à 24 h avant le cours.</p>
</div></body></html>`;
  return { subject, html, when, montreal };
}

function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Returns an async mailer for bookLesson, or null when mail is not set up.
export function createBookingMailer(env, { fetchImpl = fetch } = {}) {
  if (!env.RESEND_API_KEY) return null;
  return async ({ record, name, startMs, endMs, studentTz, eventId, seq, moving, shiftWeeks }) => {
    const to = String((record && record.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, skipped: 'no_email' };
    const content = bookingMailContent({ name, startMs, endMs, studentTz, moving, shiftWeeks });
    const ics = buildIcs({
      eventId, seq, startMs, endMs, now: Date.now(),
      summary: 'Cours de piano — Master Hub', description: '1 h 30 de cours en visio.',
    });
    const bcc = String(env.BOOKING_BCC || '').split(',').map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Master Hub <noreply@piano-key.com>',
        to: [to],
        ...(bcc.length ? { bcc } : {}),
        subject: content.subject,
        html: content.html,
        attachments: [{ filename: 'cours.ics', content: toBase64(ics), content_type: 'text/calendar; charset=utf-8; method=PUBLISH' }],
      }),
    });
    if (!res.ok) {
      console.error('[booking/mail] Resend HTTP', res.status);
      return { ok: false };
    }
    return { ok: true };
  };
}
