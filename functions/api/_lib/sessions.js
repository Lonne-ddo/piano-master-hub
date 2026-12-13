// ─── Sessions de cours (élèves « avec fin ») ──────────────────────
// Modèle stocké dans eleve:<slug> :
//   sessions = [{ n, cours: [{ n, date: "YYYY-MM-DD"|null, heure: "HH:MM"|"" }],
//                 initial: [{ date, heure }] }]
//   - 8 cours par session, 1 par semaine à la création
//   - initial = dates de départ, pour « Réinitialiser les dates »
// Élève « sans fin » (ex. Tara) : jamais de session, numérotation continue.
// Élève « avec fin » sans session enregistrée (ex. Diane, archivés) :
//   sessions CALCULÉES à la lecture à partir des dates des séances publiées
//   (paquets de 8, rien n'est écrit ni supprimé) ; elles sont enregistrées
//   au premier changement fait dans l'admin.
//
// Rattachement séance → cours : chaque séance publiée prend le cours dont la
// date est la plus proche (au plus LINK_MAX_DAYS jours d'écart, un cours ne
// reçoit qu'une séance). Recalculé à chaque écriture et à chaque lecture.

export const COURS_PER_SESSION = 8;
export const MAX_SESSIONS = 40;
export const LINK_MAX_DAYS = 21;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// ── Dates (calcul en UTC : pas de décalage d'heure d'été) ─────────
export function isIsoDate(s) {
  if (typeof s !== 'string') return false;
  const m = s.match(DATE_RE);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

export function isTime(s) {
  return typeof s === 'string' && TIME_RE.test(s);
}

function dayNumber(iso) {
  const m = iso.match(DATE_RE);
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000;
}

function fromDayNumber(n) {
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  return isIsoDate(iso) ? fromDayNumber(dayNumber(iso) + days) : null;
}

export function daysBetween(a, b) {
  return dayNumber(b) - dayNumber(a);
}

export function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

// ── Nettoyage d'une liste de sessions (stockée ou reçue) ─────────
// Champs de réservation (Google Agenda) conservés sur un cours réservé.
const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,1024}$/;
function cleanBooking(c) {
  if (!c || typeof c.event_id !== 'string' || !EVENT_ID_RE.test(c.event_id)) return {};
  const out = { event_id: c.event_id };
  if (typeof c.event_link === 'string' && /^https:\/\//.test(c.event_link) && c.event_link.length <= 2048) out.event_link = c.event_link;
  if (c.booked_by === 'eleve' || c.booked_by === 'admin') out.booked_by = c.booked_by;
  if (typeof c.booked_at === 'string' && c.booked_at.length <= 40) out.booked_at = c.booked_at;
  if (Number.isInteger(c.ics_seq) && c.ics_seq >= 0 && c.ics_seq < 1000) out.ics_seq = c.ics_seq;
  if (c.cal_sync === 'pending') out.cal_sync = 'pending';
  return out;
}

function cleanCours(c) {
  return {
    date: c && isIsoDate(c.date) ? c.date : null,
    heure: c && isTime(c.heure) ? c.heure : '',
    ...cleanBooking(c),
  };
}

export function cleanSessions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_SESSIONS).map((s, i) => {
    const cours = Array.from({ length: COURS_PER_SESSION }, (_, k) => ({
      n: k + 1,
      ...cleanCours(s && Array.isArray(s.cours) ? s.cours[k] : null),
    }));
    const initialRaw = s && Array.isArray(s.initial) && s.initial.length === COURS_PER_SESSION ? s.initial : cours;
    const out = { n: i + 1, cours, initial: initialRaw.map(c => ({ date: cleanCours(c).date, heure: cleanCours(c).heure })) };
    if (s && s.auto === true) out.auto = true;
    return out;
  });
}

// 8 cours hebdomadaires à partir du 1er
export function weeklyCours(date, heure) {
  return Array.from({ length: COURS_PER_SESSION }, (_, k) => ({
    n: k + 1, date: addDays(date, 7 * k), heure: isTime(heure) ? heure : '',
  }));
}

// Sessions calculées depuis les séances publiées (paquets de 8 dates)
export function deriveSessions(history) {
  const dates = [...new Set((Array.isArray(history) ? history : [])
    .map(s => s && s.date).filter(isIsoDate))].sort();
  const sessions = [];
  for (let i = 0; i < dates.length; i += COURS_PER_SESSION) {
    const chunk = dates.slice(i, i + COURS_PER_SESSION);
    const cours = Array.from({ length: COURS_PER_SESSION }, (_, k) => ({
      n: k + 1, date: chunk[k] || null, heure: '',
    }));
    sessions.push({
      n: sessions.length + 1,
      cours,
      initial: cours.map(c => ({ date: c.date, heure: c.heure })),
      auto: true,
    });
  }
  return sessions;
}

export function hasStoredSessions(record) {
  return !!(record && Array.isArray(record.sessions) && record.sessions.length);
}

// Sessions en vigueur pour un élève (stockées, sinon calculées ; aucune en sans fin)
export function effectiveSessions(record, history) {
  if (record && record.accompagnement === 'sans_fin') return [];
  if (hasStoredSessions(record)) return cleanSessions(record.sessions);
  return deriveSessions(history);
}

// ── Rattachement séances → cours ─────────────────────────────────
// Écrit s.session et s.cours (numéros) sur chaque séance, ou null.
// Appariement glouton par écart de date croissant : déterministe, un cours
// ne reçoit qu'une séance, une séance qu'un cours.
export function linkSeances(history, sessions) {
  const list = Array.isArray(history) ? history : [];
  const pairs = [];
  list.forEach((s, si) => {
    if (s) { s.session = null; s.cours = null; }
    if (!s || !isIsoDate(s.date)) return;
    (sessions || []).forEach(sess => {
      sess.cours.forEach(c => {
        if (!c.date) return;
        const dist = Math.abs(daysBetween(c.date, s.date));
        if (dist <= LINK_MAX_DAYS) pairs.push({ si, sn: sess.n, cn: c.n, dist, cdate: c.date });
      });
    });
  });
  pairs.sort((a, b) => a.dist - b.dist || (a.cdate < b.cdate ? -1 : a.cdate > b.cdate ? 1 : 0) || a.si - b.si);
  const usedSeance = new Set();
  const usedCours = new Set();
  for (const p of pairs) {
    const key = p.sn + ':' + p.cn;
    if (usedSeance.has(p.si) || usedCours.has(key)) continue;
    usedSeance.add(p.si);
    usedCours.add(key);
    list[p.si].session = p.sn;
    list[p.si].cours = p.cn;
  }
  return list;
}

// ── Session « courante » (stats, date de fin) ─────────────────────
// La dernière session commencée (1er cours ≤ aujourd'hui), sinon la 1re.
// Session courante : la dernière commencée ; si elle est terminée (8e cours
// passé) et qu'une session suit, c'est la suivante (à venir).
export function currentSession(sessions, today = todayIso()) {
  if (!sessions || !sessions.length) return null;
  let idx = 0;
  sessions.forEach((s, i) => {
    const first = s.cours[0] && s.cours[0].date;
    if (first && first <= today) idx = i;
  });
  const last = lastCoursDate(sessions[idx]);
  if (last && last < today && idx + 1 < sessions.length) idx += 1;
  return sessions[idx];
}

export function lastCoursDate(session) {
  const last = session && session.cours[COURS_PER_SESSION - 1];
  return last && last.date ? last.date : null;
}

// ── Actions admin ────────────────────────────────────────────────
// body : { action: 'create', date, heure } | { action: 'create', cours: [{date, heure}×8] }
//      | { action: 'shift', session, cours }   → ce cours et les suivants + 7 jours
//      | { action: 'set', session, cours, date, heure }
//      | { action: 'reset', session }          → dates de départ
//      | { action: 'delete', session }         → dernière session, sans séance rattachée
// Retourne { ok: true, sessions } (à enregistrer) ou { ok: false, status, error }.
function fail(error, status = 400) { return { ok: false, status, error }; }

function findSession(sessions, n) {
  const num = Number(n);
  return Number.isInteger(num) ? sessions.find(s => s.n === num) || null : null;
}

function checkOrder(cours) {
  let prev = null;
  for (const c of cours) {
    if (!c.date) continue;
    if (prev && c.date <= prev) return false;
    prev = c.date;
  }
  return true;
}

export function applySessionAction(record, history, body) {
  if (!body || typeof body !== 'object') return fail('JSON invalide');
  if (record && record.accompagnement === 'sans_fin') {
    return fail('Accompagnement sans fin : pas de sessions');
  }
  // Base : sessions enregistrées, sinon celles calculées (enregistrées dès maintenant)
  const sessions = effectiveSessions(record, history).map(s => {
    const copy = { n: s.n, cours: s.cours.map(c => ({ ...c })), initial: s.initial.map(c => ({ ...c })) };
    return copy;
  });
  const action = body.action;

  if (action === 'create') {
    if (sessions.length >= MAX_SESSIONS) return fail('Nombre maximum de sessions atteint');
    let cours;
    if (Array.isArray(body.cours)) {
      if (body.cours.length !== COURS_PER_SESSION) return fail(`${COURS_PER_SESSION} cours attendus`);
      cours = body.cours.map((c, k) => {
        if (!c || !isIsoDate(c.date)) return null;
        if (c.heure !== undefined && c.heure !== '' && !isTime(c.heure)) return null;
        return { n: k + 1, date: c.date, heure: isTime(c.heure) ? c.heure : '' };
      });
      if (cours.some(c => !c)) return fail('Dates (AAAA-MM-JJ) ou heures (HH:MM) invalides');
      if (!checkOrder(cours)) return fail('Les dates des cours doivent se suivre');
    } else {
      if (!isIsoDate(body.date)) return fail('Date du 1er cours invalide (AAAA-MM-JJ)');
      if (body.heure !== undefined && body.heure !== '' && !isTime(body.heure)) return fail('Heure invalide (HH:MM)');
      cours = weeklyCours(body.date, body.heure);
    }
    const prev = sessions[sessions.length - 1];
    const prevEnd = prev ? prev.cours.map(c => c.date).filter(Boolean).pop() : null;
    if (prevEnd && cours[0].date <= prevEnd) {
      return fail(`La session ${sessions.length + 1} doit commencer après le dernier cours de la session ${prev.n} (${prevEnd})`);
    }
    sessions.push({
      n: sessions.length + 1,
      cours,
      initial: cours.map(c => ({ date: c.date, heure: c.heure })),
    });
    return { ok: true, sessions };
  }

  const sess = findSession(sessions, body.session);
  if (!sess) return fail('Session introuvable', 404);

  if (action === 'shift') {
    const k = Number(body.cours);
    if (!Number.isInteger(k) || k < 1 || k > COURS_PER_SESSION) return fail('Cours invalide');
    for (let i = k - 1; i < COURS_PER_SESSION; i++) {
      if (sess.cours[i].date) sess.cours[i].date = addDays(sess.cours[i].date, 7);
    }
    const next = sessions.find(s => s.n === sess.n + 1);
    const firstNext = next && next.cours[0].date;
    const end = sess.cours.map(c => c.date).filter(Boolean).pop();
    if (firstNext && end && end >= firstNext) {
      return fail(`Décalage impossible : la session ${sess.n} finirait après le début de la session ${next.n}`);
    }
    return { ok: true, sessions };
  }

  if (action === 'set') {
    const k = Number(body.cours);
    if (!Number.isInteger(k) || k < 1 || k > COURS_PER_SESSION) return fail('Cours invalide');
    const c = sess.cours[k - 1];
    if (body.date !== undefined) {
      if (!isIsoDate(body.date)) return fail('Date invalide (AAAA-MM-JJ)');
      c.date = body.date;
    }
    if (body.heure !== undefined) {
      if (body.heure !== '' && !isTime(body.heure)) return fail('Heure invalide (HH:MM)');
      c.heure = body.heure;
    }
    if (!checkOrder(sess.cours)) {
      return fail(`Le cours ${k} doit rester entre le cours ${k - 1} et le cours ${k + 1}`);
    }
    const prev = sessions.find(s => s.n === sess.n - 1);
    const next = sessions.find(s => s.n === sess.n + 1);
    const prevEnd = prev && prev.cours.map(x => x.date).filter(Boolean).pop();
    const nextStart = next && next.cours[0].date;
    const dates = sess.cours.map(x => x.date).filter(Boolean);
    if ((prevEnd && dates[0] <= prevEnd) || (nextStart && dates[dates.length - 1] >= nextStart)) {
      return fail('Les sessions ne peuvent pas se chevaucher');
    }
    return { ok: true, sessions };
  }

  if (action === 'reset') {
    sess.cours = sess.initial.map((c, k) => ({ ...sess.cours[k], n: k + 1, date: c.date, heure: c.heure }));
    return { ok: true, sessions };
  }

  if (action === 'delete') {
    if (sess.n !== sessions.length) return fail('Seule la dernière session peut être supprimée');
    const linked = linkSeances((history || []).map(s => ({ ...s })), sessions)
      .some(s => s.session === sess.n);
    if (linked) return fail('Cette session a des séances publiées : impossible de la supprimer');
    sessions.pop();
    return { ok: true, sessions };
  }

  return fail('Action inconnue');
}

// Forme exposée. Dates de départ (statut « décalé ») et lien de l'événement
// Google : admin uniquement. L'élève sait seulement qu'un cours est réservé.
export function publicSessions(sessions, { withInitial = false } = {}) {
  return (sessions || []).map(s => ({
    n: s.n,
    cours: s.cours.map((c, k) => ({
      n: c.n, date: c.date, heure: c.heure,
      ...(c.event_id ? { booked: true } : {}),
      ...(withInitial ? { initial_date: s.initial[k] ? s.initial[k].date : null } : {}),
      ...(withInitial && c.event_id ? { booked_by: c.booked_by || 'eleve', event_link: c.event_link || null } : {}),
      ...(withInitial && c.event_id && c.cal_sync === 'pending' ? { cal_sync: 'pending' } : {}),
    })),
    ...(s.auto ? { auto: true } : {}),
  }));
}
