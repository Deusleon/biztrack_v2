// FILE PATH: frontend/src/contexts/SubscriptionContext.jsx
import { createContext, useContext, useState, useEffect } from 'react';
import { useStore } from './StoreContext';
import { subscriptionService } from '../services/api';

const SubscriptionContext = createContext({ locked: false, entitlements: null });

/**
 * Whether the current store's subscription has lapsed. The server answers 402 to everything once it has;
 * utils/api.js announces that, and the app then shows the Subscription page instead of a screen of errors.
 * Switching to another store starts fresh (its subscription may be fine).
 */
export const SubscriptionProvider = ({ children }) => {
  const { currentStore } = useStore();
  const [locked, setLocked] = useState(false);
  const [entitlements, setEntitlements] = useState(null);

  useEffect(() => { setLocked(false); }, [currentStore?.id]);
  useEffect(() => {
    if (!currentStore?.id) {
      setEntitlements({ planCode: null, features: null, open: true, developer: false });
      return undefined;
    }
    let live = true;
    setEntitlements(null);
    subscriptionService.entitlements()
      .then((row) => { if (live) setEntitlements(row); })
      .catch(() => { if (live) setEntitlements({ planCode: null, features: [], open: false, developer: false }); });
    return () => { live = false; };
  }, [currentStore?.id]);
  useEffect(() => {
    const on = () => setLocked(true);
    window.addEventListener('biztrack:subscription-locked', on);
    return () => window.removeEventListener('biztrack:subscription-locked', on);
  }, []);

  return <SubscriptionContext.Provider value={{ locked, entitlements, unlock: () => setLocked(false) }}>{children}</SubscriptionContext.Provider>;
};

export const useSubscription = () => useContext(SubscriptionContext);
