// POST /api/analyse/upload: optional assignedTo (student of the fiche).
// Fake KV + R2, piano solo (no Replicate call). No network, no secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { onRequestPost, parseAssignedTo } from '../../functions/api/analyse/upload.js';
import { buildAdminPasswordCookieValue } from '../../functions/api/_lib/session.js';

function fakeEnv() {
  const kv = new Map();
  const r2 = new Map();
  return {
    ADMIN_PASSWORD: 'testpw',
    SESSION_HMAC_KEY: 'testkey',
    kv, r2,
    MASTERHUB_ANALYSE: {
      async get(k, o) { const v = kv.get(k); return v == null ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
      async put(k, v) { kv.set(k, v); },
      async list() { return { keys: [...kv.keys()].map((name) => ({ name })), list_complete: true }; },
    },
    MASTERHUB_STUDENTS: {
      async get(k) { return k === 'eleves:list' ? ['japhet', 'tara'] : null; },
    },
    ANALYSE_R2: {
      async put(k, body) { r2.set(k, true); },
      async delete(k) { r2.delete(k); },
    },
  };
}

async function upload(env, fields) {
  const fd = new FormData();
  fd.append('file', new File([new Uint8Array(2048)], 'morceau.mp3', { type: 'audio/mpeg' }));
  fd.append('title', 'Morceau test');
  fd.append('pianoSolo', 'true');
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const cookie = 'mh_admin_pw=' + (await buildAdminPasswordCookieValue(env));
  const req = new Request('https://hub.test/api/analyse/upload', { method: 'POST', body: fd, headers: { cookie } });
  const res = await onRequestPost({ request: req, env });
  return { status: res.status, body: await res.json() };
}
const saved = (env, id) => JSON.parse(env.kv.get('analyse:' + id));

test('with assignedTo: the piece is assigned to that student', async () => {
  const env = fakeEnv();
  const r = await upload(env, { assignedTo: 'japhet' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(saved(env, r.body.id).assignedTo, ['japhet']);
  assert.equal(saved(env, r.body.id).status, 'success');
  // Case and spaces are tolerated, the slug is stored clean.
  const r2 = await upload(env, { assignedTo: ' Tara ' });
  assert.deepEqual(saved(env, r2.body.id).assignedTo, ['tara']);
});

test('invalid or unknown slug: refused, nothing stored', async () => {
  for (const bad of ['../japhet', 'inconnu', 'a b', 'x'.repeat(90)]) {
    const env = fakeEnv();
    const r = await upload(env, { assignedTo: bad });
    assert.equal(r.status, 400, bad);
    assert.equal(r.body.error, 'assignedTo_invalid');
    assert.equal(env.kv.size, 0);
    assert.equal(env.r2.size, 0, 'refused before the file is stored');
  }
});

test('without assignedTo: unchanged (not assigned)', async () => {
  const env = fakeEnv();
  const r = await upload(env, {});
  assert.equal(r.status, 201);
  assert.deepEqual(saved(env, r.body.id).assignedTo, []);
  const r2 = await upload(env, { assignedTo: '' });
  assert.deepEqual(saved(env, r2.body.id).assignedTo, []);
});

test('video: hidden for the student by default, even when assigned', async () => {
  const env = fakeEnv();
  const fd = { assignedTo: 'japhet' };
  const form = new FormData();
  form.append('file', new File([new Uint8Array(2048)], 'clip.mp4', { type: 'video/mp4' }));
  form.append('title', 'Clip');
  form.append('pianoSolo', 'true');
  form.append('assignedTo', fd.assignedTo);
  const cookie = 'mh_admin_pw=' + (await buildAdminPasswordCookieValue(env));
  const res = await onRequestPost({ request: new Request('https://hub.test/api/analyse/upload', { method: 'POST', body: form, headers: { cookie } }), env });
  const body = await res.json();
  const rec = saved(env, body.id);
  assert.equal(rec.hasVideo, true);
  assert.equal(rec.videoVisible, false);
  assert.deepEqual(rec.assignedTo, ['japhet']);
});

test('parseAssignedTo', async () => {
  const env = fakeEnv();
  assert.deepEqual(await parseAssignedTo(null, env), []);
  assert.deepEqual(await parseAssignedTo('japhet', env), ['japhet']);
  assert.equal(await parseAssignedTo('JAPHET;drop', env), null);
});
