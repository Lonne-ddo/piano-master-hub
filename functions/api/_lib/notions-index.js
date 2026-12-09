// ─── Index des notions (data/notions.json, embarqué au build) ──────
// Sert à valider les ids de notions d'une séance et à renvoyer leurs noms
// à l'élève (GET /api/eleves/:slug/seances).

import index from '../../../data/notions.json';

const BY_ID = new Map();
for (const n of (index && Array.isArray(index.notions) ? index.notions : [])) {
  if (n && typeof n.id === 'string') BY_ID.set(n.id, { id: n.id, name: String(n.name || n.id), fiche: n.fiche === true });
}

export const NOTION_ID_RE = /^[a-z0-9-]{1,80}$/;
export const NOTIONS_MAX = 30;

// Liste d'ids propre : chaînes connues de l'index, sans doublon.
export function cleanNotionIds(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const id of v) {
    if (typeof id !== 'string' || !NOTION_ID_RE.test(id) || !BY_ID.has(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= NOTIONS_MAX) break;
  }
  return out;
}

// Ids → [{ id, name, fiche }] (ids inconnus ignorés)
export function resolveNotions(ids) {
  return (Array.isArray(ids) ? ids : []).map(id => BY_ID.get(id)).filter(Boolean);
}
