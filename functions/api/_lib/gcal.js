// ─── Minimal Google Calendar client ──────────────────────────────
// Only what booking needs. The client is a plain object so tests can pass a
// fake one with the same methods:
//   listEvents(calendarId, { timeMin, timeMax }) → [{ id, summary, status,
//       start: { dateTime | date }, end: { dateTime | date }, extendedProperties }]
//   freeBusy(calendarId, { timeMin, timeMax }) → [{ start, end }]  (ISO strings)
// Fails closed: any Google error throws, so no slot is offered on doubt.

import { getAccessToken } from './google-auth.js';

const API = 'https://www.googleapis.com/calendar/v3';
const EVENT_FIELDS = 'nextPageToken,items(id,status,summary,start,end,transparency,extendedProperties,htmlLink)';

export function createGcalClient(env, { fetchImpl = fetch } = {}) {
  async function call(path, init = {}) {
    const token = await getAccessToken(env, { fetchImpl });
    const res = await fetchImpl(API + path, {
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
  };
}
