// ─── GET /api/eleves/:slug/seances ───────────────────────────────
// Historique des séances publiées (formulaire post-séance), de la plus
// récente à la plus ancienne.
// Auth : élève sur sa propre fiche (mh_session) ou admin (mh_admin_pw).
// Whitelist des champs : JAMAIS de note_coach (privée coach).
// Réponse : { slug, accompagnement, sessions: [{ n, cours: [{ n, date, heure }] }],
//             seances: [{ id, n, date, titre, resume, devoirs, livrable,
//                         session, cours, notions: [{ id, name, fiche }] }] }
// sessions : vide en accompagnement sans fin ; calculées depuis les dates
// des séances si aucune n'est enregistrée (auto: true). L'admin reçoit en
// plus la date de départ de chaque cours (initial_date, statut « décalé »).

import { requireEleveOrAdmin } from '../../_lib/session.js';
import { readSeances, SLUG_RE } from '../../_lib/save-seance.js';
import { effectiveSessions, linkSeances, publicSessions } from '../../_lib/sessions.js';
import { resolveNotions } from '../../_lib/notions-index.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

const strList = v => (Array.isArray(v) ? v.filter(s => typeof s === 'string' && s) : []);

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet({ params, request, env }) {
  const slug = String(params.slug || '').toLowerCase();
  if (!SLUG_RE.test(slug)) return jsonResponse({ error: 'invalid_slug' }, 400);

  const auth = await requireEleveOrAdmin(slug, request, env);
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  let history, record;
  try {
    history = await readSeances(env, slug);
    record = await env.MASTERHUB_STUDENTS.get(`eleve:${slug}`, { type: 'json' });
  } catch (e) {
    return jsonResponse({ error: 'kv_error', detail: e?.message || '' }, 500);
  }

  // Rattachement recalculé à la lecture (sessions modifiées depuis la publication)
  const sessions = effectiveSessions(record || {}, history);
  linkSeances(history, sessions);

  // Historique stocké en ordre chronologique croissant (tri stable) :
  // l'inverse donne la plus récente d'abord.
  const seances = history.slice().reverse().map(s => ({
    id: s.id || null,
    n: Number.isInteger(s.n) ? s.n : null,
    date: typeof s.date === 'string' ? s.date : '',
    titre: typeof s.titre === 'string' ? s.titre : '',
    resume: strList(s.resume),
    devoirs: strList(s.devoirs),
    livrable: typeof s.livrable === 'string' ? s.livrable : '',
    session: Number.isInteger(s.session) ? s.session : null,
    cours: Number.isInteger(s.cours) ? s.cours : null,
    notions: resolveNotions(s.notions),
  }));

  return jsonResponse({
    slug,
    accompagnement: record && record.accompagnement === 'sans_fin' ? 'sans_fin' : 'avec_fin',
    sessions: publicSessions(sessions, { withInitial: auth.role === 'admin' }),
    seances,
  });
}
