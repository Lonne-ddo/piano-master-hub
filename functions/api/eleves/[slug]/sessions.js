// ─── POST /api/eleves/:slug/sessions ─────────────────────────────
// Admin uniquement (cookie mh_admin_pw). Gère les sessions de 8 cours :
//   { action: 'create', date, heure }              → 8 cours hebdomadaires
//   { action: 'create', cours: [{ date, heure }×8] } → dates choisies (migration)
//   { action: 'shift', session, cours }            → ce cours et les suivants + 1 semaine
//   { action: 'set', session, cours, date?, heure? } → modification manuelle
//   { action: 'reset', session }                   → dates de départ
//   { action: 'delete', session }                  → dernière session, sans séance publiée
// Après chaque action : rattachement des séances, stats et numéros recalculés
// (_lib/save-seance.js → commitHistory). Logique : _lib/sessions.js.
// Réponse : { ok, sessions, data, seances } ou { error }.

import { requireAdminPassword } from '../../_lib/session.js';
import { readSeances, commitHistory, SLUG_RE } from '../../_lib/save-seance.js';
import { applySessionAction, effectiveSessions, publicSessions } from '../../_lib/sessions.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost({ params, request, env }) {
  if (!(await requireAdminPassword(request, env))) return jsonResponse({ error: 'unauthorized' }, 401);

  const slug = String(params.slug || '').toLowerCase();
  if (!SLUG_RE.test(slug)) return jsonResponse({ error: 'invalid_slug' }, 400);

  let body;
  try { body = await request.json(); }
  catch { return jsonResponse({ error: 'JSON invalide' }, 400); }

  let record, history;
  try {
    record = await env.MASTERHUB_STUDENTS.get(`eleve:${slug}`, { type: 'json' });
    history = await readSeances(env, slug);
  } catch (e) {
    return jsonResponse({ error: 'kv_error', detail: e?.message || '' }, 500);
  }
  if (!record) return jsonResponse({ error: 'Élève introuvable' }, 404);

  const res = applySessionAction(record, history, body);
  if (!res.ok) return jsonResponse({ error: res.error }, res.status);

  const next = { ...record, sessions: res.sessions };
  const saved = await commitHistory(env, slug, next, history);
  if (!saved.ok) return jsonResponse({ error: saved.error, detail: saved.detail }, saved.status);

  return jsonResponse({
    ok: true,
    sessions: publicSessions(effectiveSessions(saved.data, saved.seances), { withInitial: true }),
    data: saved.data,
    seances: saved.seances,
  });
}
