// ─── Booking slots: pure computation + Google reads ──────────────
// Free slots = opening windows ("Dispo cours" events)
//            − busy times of GCAL_MAIN_ID (freeBusy only)
//            − every other event of GCAL_DISPO_ID (booked lessons, blocks)
// Opening windows come from GCAL_AVAIL_ID when it is set: only its events
// titled "Dispo cours" count, its other events neither open nor block, and
// old "Dispo cours" events left in GCAL_DISPO_ID are ignored (transition).
// Without GCAL_AVAIL_ID: windows are the "Dispo cours" of GCAL_DISPO_ID.
// cut into 90-minute blocks starting on the hour or half-hour (every 30 min),
// at least 24 h after now. Only { start, end } ever leaves this module:
// no title, place or description of any event.

import {
  BOOKING_TZ, tzOffsetMinutes, toZonedIso, zonedMidnight, zonedDate, addDaysIso,
} from './tz.js';

export const SLOT_MINUTES = 90;
export const SLOT_STEP_MINUTES = 30;
export const LEAD_HOURS = 24;
export const MAX_RANGE_DAYS = 21;
export const DISPO_TITLE = 'dispo cours';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function isDispoEvent(ev) {
  const title = String((ev && ev.summary) || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  return title === DISPO_TITLE;
}

// Google start/end ({ dateTime } or all-day { date }) → epoch ms.
function eventEdge(edge, tz) {
  if (!edge) return null;
  if (edge.dateTime) {
    const t = Date.parse(edge.dateTime);
    return Number.isFinite(t) ? t : null;
  }
  if (edge.date) return zonedMidnight(edge.date, tz);
  return null;
}

function toInterval(ev, tz) {
  const start = eventEdge(ev && ev.start, tz);
  const end = eventEdge(ev && ev.end, tz);
  return (start !== null && end !== null && end > start) ? [start, end] : null;
}

function mergeIntervals(list) {
  const sorted = list.filter(Boolean).slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

function subtractIntervals(open, busy) {
  const out = [];
  for (const [s0, e0] of open) {
    let pieces = [[s0, e0]];
    for (const [bs, be] of busy) {
      const next = [];
      for (const [s, e] of pieces) {
        if (be <= s || bs >= e) { next.push([s, e]); continue; }
        if (bs > s) next.push([s, bs]);
        if (be < e) next.push([be, e]);
      }
      pieces = next;
      if (!pieces.length) break;
    }
    out.push(...pieces);
  }
  return out;
}

// First instant ≥ t whose wall clock (in tz) falls on a step boundary.
function alignUp(t, stepMin, tz) {
  const step = stepMin * MIN;
  const off = tzOffsetMinutes(t, tz) * MIN;
  const local = t + off;
  const alignedLocal = Math.ceil(local / step) * step;
  let aligned = alignedLocal - off;
  // Offset may differ on the other side of a DST switch: re-check once.
  const off2 = tzOffsetMinutes(aligned, tz) * MIN;
  if (off2 !== off) {
    aligned = Math.ceil((t + off2) / step) * step - off2;
    if (aligned < t) aligned += step;
  }
  return aligned;
}

// Blocks of `length` every `step` inside the intervals, aligned on the zone.
function blocksIn(intervals, length, stepMinutes, tz) {
  const step = stepMinutes * MIN;
  const out = [];
  for (const [s, e] of intervals) {
    for (let t = alignUp(s, stepMinutes, tz); t + length <= e; t += step) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

// Pure: Google data in, { free, taken } out — start times (ms) of 90-min
// blocks inside "Dispo cours" windows; `taken` = blocks that are not free
// (shown crossed out, never with a reason). `ignoreEventIds`: the student's
// own booking when moving it, so it does not block its own neighbourhood.
// `availEvents`: events of the dedicated windows calendar (GCAL_AVAIL_ID);
// undefined/null = no such calendar, windows read from `dispoEvents`.
export function computeGrid({
  dispoEvents = [], availEvents = null, mainBusy = [], from, to, now, ignoreEventIds = [],
  tz = BOOKING_TZ, slotMinutes = SLOT_MINUTES, stepMinutes = SLOT_STEP_MINUTES, leadHours = LEAD_HOURS,
}) {
  const alive = (ev) => ev && ev.status !== 'cancelled';
  const live = dispoEvents.filter((ev) => alive(ev) && !ignoreEventIds.includes(ev.id));
  const windows = Array.isArray(availEvents) ? availEvents.filter(alive) : live;
  const open = mergeIntervals(windows.filter(isDispoEvent).map((ev) => toInterval(ev, tz)));
  const busy = mergeIntervals([
    ...live.filter((ev) => !isDispoEvent(ev)).map((ev) => toInterval(ev, tz)),
    ...mainBusy.map((b) => {
      const s = Date.parse(b && b.start);
      const e = Date.parse(b && b.end);
      return (Number.isFinite(s) && Number.isFinite(e) && e > s) ? [s, e] : null;
    }),
  ]);

  // Requested range, starting no earlier than now + 24 h.
  const earliest = Math.max(from, now + leadHours * HOUR);
  const clipped = open
    .map(([s, e]) => [Math.max(s, earliest), Math.min(e, to)])
    .filter(([s, e]) => e > s);
  const free = subtractIntervals(clipped, busy);

  const length = slotMinutes * MIN;
  const freeStarts = blocksIn(free, length, stepMinutes, tz);
  const freeSet = new Set(freeStarts);
  const taken = blocksIn(clipped, length, stepMinutes, tz).filter((t) => !freeSet.has(t));
  return { free: freeStarts, taken, length };
}

function toSlot(t, length, tz) {
  return { start: toZonedIso(t, tz), end: toZonedIso(t + length, tz) };
}

// Pure: [{ start, end }] of free slots (ISO with the tz offset).
export function computeSlots(args) {
  const tz = args.tz || BOOKING_TZ;
  const g = computeGrid(args);
  return g.free.map((t) => toSlot(t, g.length, tz));
}

// ?from=&to= → { from, to } in ms, or { error }.
// Accepts "YYYY-MM-DD" (Toronto day; `to` is inclusive) or an ISO date-time
// with an offset. Defaults: from = now, to = from + 21 days.
export function parseRange(fromRaw, toRaw, now, tz = BOOKING_TZ) {
  const parseEdge = (raw, isEnd) => {
    if (!raw) return null;
    const s = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      return zonedMidnight(isEnd ? addDaysIso(s, 1) : s, tz);
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) return NaN;
    return Date.parse(s);
  };
  let from = parseEdge(fromRaw, false);
  let to = parseEdge(toRaw, true);
  if (Number.isNaN(from) || Number.isNaN(to)) return { error: 'bad_date' };
  if (from === null) from = now;
  if (to === null) to = zonedMidnight(addDaysIso(zonedDate(from, tz), MAX_RANGE_DAYS), tz);
  if (!(to > from)) return { error: 'bad_range' };
  // 21 days, with one hour of tolerance for a DST change inside the range.
  if (to - from > MAX_RANGE_DAYS * DAY + HOUR) return { error: 'range_too_long' };
  return { from, to };
}

// Reads Google and computes the slots. `gcal` is the client from gcal.js
// (or a fake with the same methods in tests).
export async function getSlots(opts) {
  const g = await getGrid(opts);
  return g.slots;
}

// Free slots + taken ones (start/end only), for the day grid.
export async function getGrid({
  gcal, dispoCalendarId, mainCalendarId, availCalendarId = null, from, to, now, tz = BOOKING_TZ, ignoreEventIds = [],
}) {
  const timeMin = new Date(from).toISOString();
  const timeMax = new Date(to).toISOString();
  const [dispoEvents, mainBusy, availEvents] = await Promise.all([
    gcal.listEvents(dispoCalendarId, { timeMin, timeMax }),
    gcal.freeBusy(mainCalendarId, { timeMin, timeMax }),
    availCalendarId ? gcal.listEvents(availCalendarId, { timeMin, timeMax }) : Promise.resolve(null),
  ]);
  const g = computeGrid({ dispoEvents, availEvents, mainBusy, from, to, now, tz, ignoreEventIds });
  return {
    slots: g.free.map((t) => toSlot(t, g.length, tz)),
    taken: g.taken.map((t) => toSlot(t, g.length, tz)),
  };
}
