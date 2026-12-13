// ─── Time zones without a library (Intl only) ────────────────────
// The booking server reasons in America/Toronto (Montréal time).
// All instants are epoch milliseconds (UTC); wall-clock conversions go
// through Intl.DateTimeFormat, which knows the DST rules.

export const BOOKING_TZ = 'America/Toronto';

// IANA zone accepted by Intl (e.g. Europe/Paris). Used for the student's « fuseau ».
export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

const formatters = new Map();
function partsFormatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

// Wall-clock fields of an instant in a zone.
export function zonedParts(ms, tz = BOOKING_TZ) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { year: out.year, month: out.month, day: out.day, hour: out.hour, minute: out.minute, second: out.second };
}

// Offset of the zone at an instant, in minutes (Toronto: -300 or -240).
export function tzOffsetMinutes(ms, tz = BOOKING_TZ) {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const floored = Math.floor(ms / 1000) * 1000;
  return Math.round((asUtc - floored) / 60000);
}

// Wall-clock time in a zone → instant. A time inside the spring-forward gap
// resolves to the instant after the gap (02:30 → 03:30); an ambiguous
// fall-back time resolves to its first occurrence.
export function zonedToUtc(year, month, day, hour = 0, minute = 0, tz = BOOKING_TZ) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const off1 = tzOffsetMinutes(guess, tz);
  let t = guess - off1 * 60000;
  const off2 = tzOffsetMinutes(t, tz);
  if (off2 !== off1) {
    const t2 = guess - off2 * 60000;
    // Keep the candidate whose wall clock matches; else (gap) the later one.
    const p = zonedParts(t2, tz);
    t = (p.hour === hour && p.minute === minute) ? t2 : Math.max(t, t2);
  }
  return t;
}

function pad(n, len = 2) { return String(n).padStart(len, '0'); }

// Instant → ISO 8601 with the zone offset, e.g. 2026-12-15T19:00:00-05:00.
export function toZonedIso(ms, tz = BOOKING_TZ) {
  const p = zonedParts(ms, tz);
  const off = tzOffsetMinutes(ms, tz);
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

// "YYYY-MM-DD" → midnight of that day in the zone.
export function zonedMidnight(isoDate, tz = BOOKING_TZ) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, tz);
}

// Calendar date of an instant in the zone, "YYYY-MM-DD".
export function zonedDate(ms, tz = BOOKING_TZ) {
  const p = zonedParts(ms, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

// "YYYY-MM-DD" + n days (calendar arithmetic, no zone involved).
export function addDaysIso(isoDate, n) {
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return d.toISOString().slice(0, 10);
}
