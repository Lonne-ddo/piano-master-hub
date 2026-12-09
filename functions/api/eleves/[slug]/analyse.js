// ─── GET /api/eleves/:slug/analyse ───────────────────────────────
// Liste les contenus Analyse assignés à un élève. Merge 2 sources :
//   1. Nouveaux records MASTERHUB_ANALYSE (single + multitrack, type explicite)
//   2. Anciens records MASTERHUB_HISTORY 'stems:*' (legacy Demucs) →
//      format unifié avec drapeau legacy: true pour router le player vers
//      les anciens endpoints /api/stems/:id/audio/:stem.
//
// Auth : admin OU élève sur sa propre fiche (requireEleveOrAdmin).
//
// Réponse : { ok, folders, items: [...] } trié uploadedAt desc.
//   folders : dossiers du coach contenant au moins un morceau assigné à
//             cet élève ({ id, name, order }, ordre du coach). Jamais de
//             dossier vide ni de dossier ne contenant que des morceaux
//             d'autres élèves.
// Items unifiés au schéma :
//   {
//     id, title, type: 'single' | 'multitrack',
//     durationSeconds, sizeBytes (best-effort), mimeType,
//     uploadedAt, status,
//     stems: ['vocals', ...]      // [] si single
//     streamUrl                   // /api/analyse/:id/stream OU /api/stems/:id/audio/vocals (1er stem si legacy)
//     trackUrlPrefix              // '/api/analyse/:id/stream/' ou '/api/stems/:id/audio/' selon legacy
//     legacy: bool                // true = vient de MASTERHUB_HISTORY stems
//     folderId                    // dossier, ou null (sans dossier + legacy)
//     videoUrl                    // original vidéo si videoVisible, sinon null
//   }

import { requireEleveOrAdmin } from '../../_lib/session.js';
import { loadFolders, sortFolders } from '../../analyse/_folders.js';
import { checkSlug, ELEVES_UNAVAILABLE } from '../../_lib/eleves-list.js';
import { isVideoVisible } from '../../analyse/_helpers.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// Liste les records MASTERHUB_ANALYSE assignés au slug.
async function listNewAnalyses(env, slug) {
  if (!env.MASTERHUB_ANALYSE) return [];
  const out = [];
  let cursor;
  while (true) {
    let page;
    try {
      page = await env.MASTERHUB_ANALYSE.list({ prefix: 'analyse:', cursor, limit: 1000 });
    } catch { return out; }
    const values = await Promise.all(
      page.keys.map((k) =>
        env.MASTERHUB_ANALYSE.get(k.name, { type: 'json' }).catch(() => null),
      ),
    );
    for (const v of values) {
      if (
        v && v.id && v.status === 'success' &&
        Array.isArray(v.assignedTo) && v.assignedTo.includes(slug)
      ) {
        const type = v.type || 'single';
        const stems = (v.r2KeysStems && typeof v.r2KeysStems === 'object')
          ? Object.keys(v.r2KeysStems) : [];
        out.push({
          id: v.id,
          title: v.title || 'Sans titre',
          type,
          durationSeconds: v.durationSeconds || 0,
          sizeBytes: v.sizeBytes || 0,
          mimeType: v.mimeType || 'audio/mpeg',
          uploadedAt: v.uploadedAt || 0,
          status: 'success',
          stems,
          streamUrl: `/api/analyse/${encodeURIComponent(v.id)}/stream`,
          trackUrlPrefix: `/api/analyse/${encodeURIComponent(v.id)}/stream/`,
          legacy: false,
          folderId: typeof v.folderId === 'string' ? v.folderId : null,
          // URL vidéo seulement si le coach a rendu la vidéo visible
          // (la liste est déjà filtrée sur les morceaux assignés à l'élève).
          videoUrl: isVideoVisible(v) ? `/api/analyse/${encodeURIComponent(v.id)}/stream` : null,
        });
      }
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  return out;
}

// Liste les anciens records MASTERHUB_HISTORY stems:* assignés au slug
// (Demucs legacy, conservés en lecture seule cf D4=b).
async function listLegacyStems(env, slug) {
  if (!env.MASTERHUB_HISTORY) return [];
  const out = [];
  let cursor;
  while (true) {
    let page;
    try {
      page = await env.MASTERHUB_HISTORY.list({ prefix: 'stems:', cursor, limit: 1000 });
    } catch { return out; }
    const values = await Promise.all(
      page.keys.map((k) =>
        env.MASTERHUB_HISTORY.get(k.name, { type: 'json' }).catch(() => null),
      ),
    );
    for (const v of values) {
      if (
        v && v.id && v.status === 'success' &&
        v.r2Keys && typeof v.r2Keys === 'object' &&
        Array.isArray(v.assignedTo) && v.assignedTo.includes(slug)
      ) {
        const tsMs = v.ts ? new Date(v.ts).getTime() : 0;
        out.push({
          id: v.id,
          title: v.title || v.originalFilename || 'Sans titre',
          type: 'multitrack',
          durationSeconds: v.durationS || 0,
          sizeBytes: Math.round((v.sizeMB || 0) * 1024 * 1024),
          mimeType: 'audio/mpeg',
          uploadedAt: Number.isFinite(tsMs) ? tsMs : 0,
          status: 'success',
          stems: Object.keys(v.r2Keys),
          streamUrl: null, // legacy n'a pas de "original" R2 séparé
          trackUrlPrefix: `/api/stems/${encodeURIComponent(v.id)}/audio/`,
          legacy: true,
          folderId: null,
        });
      }
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  return out;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function onRequestGet({ params, request, env }) {
  const slug = String(params?.slug || '').toLowerCase();
  const known = await checkSlug(env, slug);
  if (known === null) return jsonResponse(ELEVES_UNAVAILABLE, 503);
  if (!known) return jsonResponse({ error: 'invalid_slug' }, 400);

  const auth = await requireEleveOrAdmin(slug, request, env);
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  const [newItems, legacyItems, allFolders] = await Promise.all([
    listNewAnalyses(env, slug),
    listLegacyStems(env, slug),
    env.MASTERHUB_ANALYSE ? loadFolders(env) : [],
  ]);

  // Dossiers visibles = ceux qui contiennent au moins un morceau de l'élève.
  // Un folderId orphelin (dossier supprimé) retombe dans « Autres ».
  const used = new Set(newItems.map((it) => it.folderId).filter(Boolean));
  const folders = sortFolders(allFolders)
    .filter((f) => used.has(f.id))
    .map((f) => ({ id: f.id, name: f.name, order: f.order }));
  const visible = new Set(folders.map((f) => f.id));
  for (const it of newItems) if (it.folderId && !visible.has(it.folderId)) it.folderId = null;

  const merged = [...newItems, ...legacyItems];
  merged.sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));

  return jsonResponse({ ok: true, folders, items: merged });
}
