import { ensureSubscriptionAccess } from './subscription.service.js';
import { limitsFor, PACKAGE_CATALOG } from '../config/packages.js';
import { isDeveloper } from '../middlewares/developerOnly.js';

/**
 * User and store caps for a known package. A store with no package, or an unknown plan, is not capped
 * here — the subscription guard already decides whether the store can be used at all.
 */
export async function assertPackageCapacity(db, { storeId, ownerId, kind, developer }) {
  if (developer) return;
  const access = await ensureSubscriptionAccess(storeId);
  const code = access.subscription?.plan_code;
  if (!access.allowed || !code || !PACKAGE_CATALOG[code]) return;
  const limits = limitsFor(code);

  if (kind === 'users') {
    if (limits.users >= 999) return;
    const { rows } = await db.query(
      'SELECT COUNT(*)::int AS n FROM store_users WHERE store_id = $1',
      [storeId],
    );
    if (rows[0].n >= limits.users) {
      const err = new Error('Package user limit');
      err.code = 'PACKAGE_USER_LIMIT';
      err.limit = limits.users;
      throw err;
    }
  }

  if (kind === 'stores') {
    if (!ownerId || limits.stores >= 999) return;
    const { rows } = await db.query(
      'SELECT COUNT(*)::int AS n FROM stores WHERE owner_id = $1',
      [ownerId],
    );
    if (rows[0].n >= limits.stores) {
      const err = new Error('Package store limit');
      err.code = 'PACKAGE_STORE_LIMIT';
      err.limit = limits.stores;
      throw err;
    }
  }
}

export function packageLimitResponse(error, lang, t) {
  if (error?.code === 'PACKAGE_USER_LIMIT') {
    return { status: 403, message: t('package_user_limit', { limit: error.limit }, lang) };
  }
  if (error?.code === 'PACKAGE_STORE_LIMIT') {
    return { status: 403, message: t('package_store_limit', { limit: error.limit }, lang) };
  }
  return null;
}

export { isDeveloper };
