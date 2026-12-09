// ─── Minimal Google Calendar client ──────────────────────────────
// Only what booking needs. The client is a plain object so tests can pass a
// fake one with the same methods:
//   listEvents(calendarId, { timeMin, timeMax }) → [{ id, summary, status,
//       start: { dateTime | date }, end: { dateTime | date }, extendedProperties }]
//   freeBusy(calendarId, { timeMin, timeMax }) → [{ start, end }]  (ISO strings)
//   insertEvent(calendarId, event) / patchEvent(calendarId, id, fields) → event
//   deleteEvent(calendarId, id)
// Events are created without guests (sendUpdates=none): nobody is invited.
// Fails closed: any Google error throws, so no slot is offered on doubt.

import { getAccessToken } from './google-auth.js';

const API = 'https://www.googleapis.com/calendar/v3';
const EVENT_FIELDS = 'nextPageToken,items(id,status,summary,start,end,created,transparency,extendedProperties,htmlLink)';

// Local testing only: GCAL_API_BASE may point at a fake server on this
// machine (http://127.0.0.1:PORT). Any other value is ignored.
function apiBase(env) {
  const v = String((env && env.GCAL_API_BASE) || '');
  return /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(v) ? v : API;
}

export function createGcalClient(env, { fetchImpl = fetch } = {}) {
  const base = apiBase(env);
  async function call(path, init = {}) {
    const token = await getAccessToken(env, { fetchImpl });
    const res = await fetchImpl(base + path, {
      ...init,
      headers: { ...(init.headers || {}), Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    });
    if (!res.ok) {
      const err = new Error('gcal_http_' + res.status);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  return {
    async listEvents(calendarId, { timeMin, timeMax }) {
      const items = [];
      let pageToken = '';
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({
          timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime',
          maxResults: '250', fields: EVENT_FIELDS,
        });
        if (pageToken) q.set('pageToken', pageToken);
        const data = await call(`/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
        for (const it of (data && data.items) || []) items.push(it);
        pageToken = data && data.nextPageToken;
        if (!pageToken) break;
      }
      return items;
    },

    async freeBusy(calendarId, { timeMin, timeMax }) {
      const data = await call('/freeBusy', {
        method: 'POST',
        body: JSON.stringify({ timeMin, timeMax, items: [{ id: calendarId }] }),
      });
      const cal = data && data.calendars && data.calendars[calendarId];
      if (!cal) throw new Error('gcal_freebusy_missing_calendar');
      if (Array.isArray(cal.errors) && cal.errors.length) {
        throw new Error('gcal_freebusy_' + (cal.errors[0].reason || 'error'));
      }
      return Array.isArray(cal.busy) ? cal.busy : [];
    },

    async insertEvent(calendarId, event) {
      return call(`/calendars/${encodeURIComponent(calendarId)}/events?sendUpdates=none`, {
        method: 'POST', body: JSON.stringify(event),
      });
    },

    async patchEvent(calendarId, eventId, fields) {
      return call(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`, {
        method: 'PATCH', body: JSON.stringify(fields),
      });
    },

    async deleteEvent(calendarId, eventId) {
      try {
        await call(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`, { method: 'DELETE' });
      } catch (e) {
        if (e.status !== 404 && e.status !== 410) throw e; // already gone
      }
    },
  };
}
