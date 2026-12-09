// ─── Booking wiring for Pages Functions (KV store, lock, config) ──
import { readSeances, commitHistory, SLUG_RE } from './save-seance.js';
import { getSessionFromRequest, requireAdminPassword } from './session.js';

export function bookingMode(env) {
  return String(env.BOOKING_MODE || 'native').trim().toLowerCase() === 'koalendar' ? 'koalendar' : 'native';
}

export function bookingConfig(env) {
  if (!env.GOOGLE_SA_JSON || !env.GCAL_DISPO_ID || !env.GCAL_MAIN_ID) return null;
  return { dispoId: env.GCAL_DISPO_ID, mainId: env.GCAL_MAIN_ID, availId: env.GCAL_AVAIL_ID || null };
}

export function kvStore(env, slug) {
  return {
    async load() {
      const record = await env.MASTERHUB_STUDENTS.get(`eleve:${slug}`, { type: 'json' });
      const history = await readSeances(env, slug);
      return { record, history };
    },
    async commit(record, history) {
      const saved = await commitHistory(env, slug, record, history);
      if (!saved.ok) throw new Error(saved.error || 'commit_failed');
      return saved;
    },
  };
}

// Short best-effort lock (KV is not atomic: Google stays the referee).
export function kvLock(env) {
  return {
    async acquire(key) {
      const held = await env.MASTERHUB_STUDENTS.get(key);
      if (held) return false;
      await env.MASTERHUB_STUDENTS.put(key, '1', { expirationTtl: 60 });
      return true;
    },
    async release(key) { await env.MASTERHUB_STUDENTS.delete(key); },
  };
}

// Who books? A student session wins (also when the admin impersonates);
// otherwise the admin, for the slug given in the body / query.
export async function resolveBookingActor(request, env, wantedSlug) {
  const session = await getSessionFromRequest(request, env);
  const isAdmin = await requireAdminPassword(request, env);
  if (session && session.slug) return { ok: true, slug: session.slug, by: isAdmin ? 'admin' : 'eleve' };
  if (isAdmin) {
    const slug = String(wantedSlug || '').toLowerCase();
    if (!SLUG_RE.test(slug)) return { ok: false, status: 400, error: 'invalid_slug' };
    return { ok: true, slug, by: 'admin' };
  }
  return { ok: false, status: 401, error: 'unauthorized' };
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
