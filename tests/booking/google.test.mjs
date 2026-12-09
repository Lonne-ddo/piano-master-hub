// Google auth (JWT RS256 via WebCrypto) and calendar client — fake HTTP.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { getAccessToken, clearGoogleAuthCache, signServiceAccountJwt } from '../../functions/api/_lib/google-auth.js';
import { createGcalClient } from '../../functions/api/_lib/gcal.js';

// Throwaway RSA key generated for the test (never a real secret).
async function makeServiceAccount() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  const pem = '-----BEGIN PRIVATE KEY-----\n' + der.match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
  return {
    publicKey: pair.publicKey,
    json: JSON.stringify({
      type: 'service_account', client_email: 'booking@test.iam.gserviceaccount.com',
      private_key_id: 'kid1', private_key: pem, token_uri: 'https://oauth2.example/token',
    }),
  };
}

function b64urlDecode(s) {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => clearGoogleAuthCache());

test('JWT is RS256, signed with the service account key, right claims', async () => {
  const sa = await makeServiceAccount();
  const jwt = await signServiceAccountJwt(JSON.parse(sa.json), { now: Date.UTC(2026, 11, 9) });
  const [h, c, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(b64urlDecode(h)), { alg: 'RS256', typ: 'JWT', kid: 'kid1' });
  const claims = JSON.parse(b64urlDecode(c));
  assert.equal(claims.iss, 'booking@test.iam.gserviceaccount.com');
  assert.equal(claims.aud, 'https://oauth2.example/token');
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/calendar');
  assert.equal(claims.exp - claims.iat, 3600);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', sa.publicKey, b64urlDecode(sig), new TextEncoder().encode(h + '.' + c));
  assert.ok(ok);
});

test('access token is cached while valid, refreshed after expiry', async () => {
  const sa = await makeServiceAccount();
  let calls = 0;
  let clock = Date.UTC(2026, 11, 9, 12);
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(url, 'https://oauth2.example/token');
    assert.match(init.body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=/);
    return jsonRes({ access_token: 'tok' + calls, expires_in: 3600 });
  };
  const env = { GOOGLE_SA_JSON: sa.json };
  const opts = { fetchImpl, now: () => clock };
  assert.equal(await getAccessToken(env, opts), 'tok1');
  clock += 30 * 60 * 1000;
  assert.equal(await getAccessToken(env, opts), 'tok1');
  assert.equal(calls, 1);
  clock += 29.5 * 60 * 1000; // within the last minute → refresh
  assert.equal(await getAccessToken(env, opts), 'tok2');
  assert.equal(calls, 2);
});

test('bad secret or token error throws', async () => {
  await assert.rejects(getAccessToken({ GOOGLE_SA_JSON: 'pas du json' }), /not valid JSON/);
  const sa = await makeServiceAccount();
  await assert.rejects(
    getAccessToken({ GOOGLE_SA_JSON: sa.json }, { fetchImpl: async () => jsonRes({ error: 'invalid_grant' }, 400) }),
    /google_token_http_400/,
  );
});

test('calendar client: paged events, freeBusy, errors fail closed', async () => {
  const sa = await makeServiceAccount();
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.startsWith('https://oauth2.example')) return jsonRes({ access_token: 'tok', expires_in: 3600 });
    seen.push([init.method || 'GET', url, init.headers && init.headers.Authorization]);
    if (url.includes('/events?')) {
      return url.includes('pageToken=p2')
        ? jsonRes({ items: [{ id: 'b' }] })
        : jsonRes({ items: [{ id: 'a' }], nextPageToken: 'p2' });
    }
    if (url.endsWith('/freeBusy')) {
      const body = JSON.parse(init.body);
      if (body.items[0].id === 'denied@x') {
        return jsonRes({ calendars: { 'denied@x': { errors: [{ reason: 'notFound' }], busy: [] } } });
      }
      return jsonRes({ calendars: { [body.items[0].id]: { busy: [{ start: 's', end: 'e' }] } } });
    }
    return jsonRes({}, 404);
  };
  const gcal = createGcalClient({ GOOGLE_SA_JSON: sa.json }, { fetchImpl });
  const items = await gcal.listEvents('dispo@group.calendar.google.com', { timeMin: '2026-12-10T00:00:00Z', timeMax: '2026-12-31T00:00:00Z' });
  assert.deepEqual(items.map((i) => i.id), ['a', 'b']);
  assert.ok(seen[0][1].includes('/calendars/dispo%40group.calendar.google.com/events?'));
  assert.ok(seen[0][1].includes('singleEvents=true'));
  assert.equal(seen[0][2], 'Bearer tok');
  assert.deepEqual(await gcal.freeBusy('main@x', { timeMin: 'a', timeMax: 'b' }), [{ start: 's', end: 'e' }]);
  await assert.rejects(gcal.freeBusy('denied@x', { timeMin: 'a', timeMax: 'b' }), /gcal_freebusy_notFound/);

  const failing = createGcalClient({ GOOGLE_SA_JSON: sa.json }, {
    fetchImpl: async (url) => url.startsWith('https://oauth2.example') ? jsonRes({ access_token: 't', expires_in: 3600 }) : jsonRes({}, 500),
  });
  await assert.rejects(failing.listEvents('x', { timeMin: 'a', timeMax: 'b' }), /gcal_http_500/);
});
