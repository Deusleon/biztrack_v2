import verifyToken from './authMiddleware.js';
import { isDeveloper } from './developerOnly.js';
import { allowsFeature } from '../config/packages.js';
import { ensureSubscriptionAccess } from '../services/subscription.service.js';

/**
 * Closes one catalog feature for the store's package. The developer account is never gated,
 * so the person who configures BizTrack can open every screen. A feature that is not in the
 * catalog is allowed.
 */
export function featureGate(feature) {
  return function gate(req, res, next) {
    const run = async () => {
      if (isDeveloper(req.user)) return next();
      const storeId = req.user?.current_store_id || req.user?.current_store_role?.store_id;
      if (!storeId) return next();
      const access = req.subscription
        ? { allowed: true, subscription: req.subscription }
        : await ensureSubscriptionAccess(storeId);
      const code = access.subscription?.plan_code;
      if (!access.allowed || allowsFeature(code, feature)) return next();
      return res.status(403).json({
        success: false,
        code: 'package_feature',
        feature,
        message: 'This feature is not included in your package. Upgrade to use it.',
      });
    };
    if (req.user) return run().catch(next);
    return verifyToken(req, res, (err) => {
      if (err) return next(err);
      return run().catch(next);
    });
  };
}
