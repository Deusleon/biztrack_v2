import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useStore } from '../contexts/StoreContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useStoreSettings } from '../hooks/useStoreSettings';
import { syncService } from '../services/api';
import { deviceId, forgetSynced, httpWaiting, localPending, localPendingSales, rememberCatalog } from './offlineDb';
import { prefetchScreens, refreshCopy, replayChanges } from './refreshCopy';
import { t } from '../utils/i18n';

const OfflineContext = createContext({ offline: false, syncing: false });
export const useOffline = () => useContext(OfflineContext);

const CHUNK = 15;
const FRESH_MS = 60 * 1000;

/** Every screen is downloaded while online, so the installed app can open it later with no internet. */
function prefetchSaleScreen() {
  prefetchScreens();
}

async function keepSent(body) {
  const rows = body?.results || [];
  await forgetSynced(rows.filter((row) => row.invoiceNumber).map((row) => row.clientSaleId));
  return rows.reduce((sum, row) => sum + (row.corrections?.length || 0), 0);
}

/**
 * When the internet returns, this covers the whole app until every sale saved
 * on this computer has been sent and the stock has been read back.
 * Another shop's sales are sent after that shop is opened.
 */
export default function OfflineSync({ children }) {
  const { isAuthenticated } = useAuth();
  const { currentStore, setCurrentStore } = useStore();
  const { settings } = useStoreSettings();
  const { lang } = useLanguage();
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const [phase, setPhase] = useState('idle');
  const [error, setError] = useState('');
  const [other, setOther] = useState(null);
  const [corrections, setCorrections] = useState(0);
  const running = useRef(false);
  const returning = useRef(typeof navigator !== 'undefined' && navigator.onLine === false);
  const lastPull = useRef(0);
  const pulledCategory = useRef(undefined);

  const pullCatalog = useCallback(async () => {
    const catalog = await syncService.catalog(settings?.defaultPriceCategory);
    await rememberCatalog(currentStore.id, catalog.products, catalog.customers);
    lastPull.current = Date.now();
    pulledCategory.current = settings?.defaultPriceCategory || '';
    window.dispatchEvent(new CustomEvent('biztrack-catalog-updated'));
  }, [currentStore?.id, settings?.defaultPriceCategory]);

  const run = useCallback(async () => {
    if (running.current || !isAuthenticated || !currentStore?.id) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setOffline(true);
      returning.current = true;
      return;
    }
    prefetchSaleScreen();
    let waiting = [];
    let edits = [];
    try { waiting = await localPending(); edits = await httpWaiting(); }
    catch { return; }
    const mine = waiting.find((row) => row.storeId === currentStore.id);
    const myEdits = edits.find((row) => row.storeId === currentStore.id);
    const category = settings?.defaultPriceCategory || '';
    if (pulledCategory.current !== undefined && pulledCategory.current !== category) lastPull.current = 0;
    const catalogDue = Date.now() - lastPull.current > FRESH_MS;
    // Coming back online, or this computer still has unsent work: nothing else runs until it has been sent.
    const mustBlock = returning.current || !!mine || !!myEdits;
    if (!mustBlock && !catalogDue) {
      const elsewhere = waiting.find((row) => row.storeId !== currentStore.id) || edits.find((row) => row.storeId !== currentStore.id);
      if (elsewhere) { setPhase('choose'); setOther(elsewhere); return; }
      setPhase('idle');
      setOffline(false);
      return;
    }
    if (!mustBlock) {
      running.current = true;
      try { await pullCatalog(); await refreshCopy(); setOffline(false); }
      catch { /* the last saved copy stays available */ }
      finally { running.current = false; }
      return;
    }
    running.current = true;
    setPhase('syncing');
    setError('');
    setOther(null);
    try {
      let corrected = 0;
      if (myEdits) await replayChanges(currentStore.id);
      if (mine) {
        const sales = await localPendingSales(currentStore.id);
        for (let i = 0; i < sales.length; i += CHUNK) {
          try {
            const result = await syncService.push(deviceId(), sales.slice(i, i + CHUNK));
            corrected += await keepSent(result);
          } catch (err) {
            corrected += await keepSent(err);
            throw err;
          }
        }
      }
      await pullCatalog();
      await refreshCopy();
      returning.current = false;
      setOffline(false);
      setCorrections(corrected);
      const left = [...await localPending(), ...await httpWaiting()];
      if (left.length) { setPhase('choose'); setOther(left[0]); }
      else setPhase('idle');
    } catch (err) {
      setPhase('error');
      setError(err.message || t('offline_sync_failed', lang));
    } finally {
      running.current = false;
    }
  }, [isAuthenticated, currentStore?.id, settings?.defaultPriceCategory, lang, pullCatalog]);

  useEffect(() => {
    const mark = () => { setOffline(true); returning.current = true; };
    const back = () => { setOffline(false); run(); };
    window.addEventListener('offline', mark);
    window.addEventListener('online', back);
    run();
    const timer = setInterval(() => { if (!running.current) run(); }, 15000);
    return () => {
      window.removeEventListener('offline', mark);
      window.removeEventListener('online', back);
      clearInterval(timer);
    };
  }, [run]);

  const blocked = phase === 'syncing' || phase === 'error' || phase === 'choose';
  return (
    <OfflineContext.Provider value={{ offline, syncing: blocked }}>
      {children}
      {blocked && (
        <div className="fixed inset-0 z-[80] bg-slate-900/70 flex items-center justify-center p-6">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 text-left space-y-3">
            <h2 className="text-lg font-bold text-gray-900">{t('offline_syncing', lang)}</h2>
            <p className="text-sm text-gray-600">{t('offline_sync_wait', lang)}</p>
            {phase === 'error' && <p className="text-sm text-red-600">{t('offline_sync_failed', lang)} {error}</p>}
            {phase === 'choose' && other && <p className="text-sm text-gray-700">{t('offline_sync_other', lang, { name: other.storeName || other.storeId })}</p>}
            {corrections > 0 && <p className="text-sm text-amber-700">{t('offline_corrections', lang, { count: corrections })}</p>}
            <div className="flex justify-end gap-2">
              {phase === 'error' && <button type="button" className="px-4 py-2 rounded bg-primary text-white text-sm" onClick={run}>{t('offline_sync_retry', lang)}</button>}
              {phase === 'choose' && other && (
                <button type="button" className="px-4 py-2 rounded bg-primary text-white text-sm" onClick={() => setCurrentStore(other.storeId)}>{t('offline_open_store', lang)}</button>
              )}
            </div>
          </div>
        </div>
      )}
    </OfflineContext.Provider>
  );
}
