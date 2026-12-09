// ─── POST /api/eleves/:slug/seance ───────────────────────────────
// Formulaire post-séance (admin uniquement, cookie mh_admin_pw).
// Body : { date, titre, resume[], devoirs[], livrable?, note_coach?, notions[]? }
//     ou { seances: [séance + replace_id?, …] } (collage groupé, une écriture)
//   dry_run: true → aperçu sans écriture : { entries: [{ n, date, session, cours, replaced }] }
// Numéro de séance et cours de session calculés côté serveur.
// Validation et enregistrement : _lib/save-seance.js.

import { requireAdminPassword } from '../../_lib/session.js';
import { saveSeance, saveSeances, SLUG_RE } from '../../_lib/save-seance.js';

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

  const dryRun = !!(body && body.dry_run === true);
  const batch = body && Array.isArray(body.seances);
  const res = (batch || dryRun)
    ? await saveSeances(env, slug, batch ? body.seances : [body], { dryRun })
    : await saveSeance(env, slug, body);
  if (!res.ok) {
    const err = { error: res.error };
    if (res.detail !== undefined) err.detail = res.detail;
    if (res.errors !== undefined) err.errors = res.errors;
    return jsonResponse(err, res.status);
  }
  if (dryRun) return jsonResponse({ ok: true, dry_run: true, entries: res.entries });
  if (batch) return jsonResponse({ ok: true, entries: res.entries, data: res.data, seances: res.seances });
  return jsonResponse({ ok: true, entry: res.entry, data: res.data, seances: res.seances });
}
