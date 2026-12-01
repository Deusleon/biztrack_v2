import crypto from 'crypto';
import pool from '../config/db.js';
import { initiateCheckout, verifyTransaction } from '../utils/clickpesaClient.js';
import { quotePackageChange, packageRank, featureSet, allAssignedFeatures, limitsFor, PACKAGE_CATALOG } from '../config/packages.js';
import { isDeveloper } from '../middlewares/developerOnly.js';
import { t } from '../utils/translate.js';
import { emitToStore, emitToUser } from '../utils/socket.js';
import * as smsService from '../utils/smsService.js';
import { TtlCache } from '../utils/ttlCache.js';
const GRACE_DAYS = Number(process.env.SUBSCRIPTION_GRACE_DAYS || 0);

function normalizeBillingCycle(value) {
  if (value === 'annual') return 'annual';
  if (value === 'quarterly') return 'quarterly';
  if (value === 'lifetime') return 'lifetime';
  if (value === 'maintenance') return 'maintenance';
  return 'monthly';
}

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  throw err;
}

function generateRef() {
  const base36 = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(1).toString('hex').toUpperCase(); // 2 chars

  return `BTS${base36}${random}`;
}

function normalizePhoneNumber(phoneNumber) {
  return String(phoneNumber || '').replace(/\s+/g, '');
}

function normalizePaymentStatus(raw) {
  const value = String(raw || '').toLowerCase();
  if (['paid', 'success', 'successful', 'completed', 'complete'].includes(value)) {
    return 'paid';
  }
  if (['failed', 'declined', 'error'].includes(value)) {
    return 'failed';
  }
  if (['expired', 'timeout'].includes(value)) {
    return 'expired';
  }
  if (['cancelled', 'canceled'].includes(value)) {
    return 'cancelled';
  }
  return 'pending';
}

async function logPaymentEvent(client, { userId, storeId, action, payload }) {
  await client.query(
    `INSERT INTO system_logs (user_id, action, description, store_id)
     VALUES ($1, $2, $3, $4)`,
    [userId || null, action, JSON.stringify(payload || {}), storeId || null]
  );
}

async function markSubscriptionExpiry(accountId) {
  await pool.query(
    `UPDATE store_subscriptions
     SET status = 'expired', updated_at = NOW()
     WHERE account_id = $1
       AND status IN ('active', 'grace')
       AND COALESCE(grace_ends_at, ends_at) IS NOT NULL
       AND COALESCE(grace_ends_at, ends_at) < NOW()`,
    [accountId]
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Guard cache
//
// ensureSubscriptionAccess() runs on EVERY authenticated request. Before, each
// run did an UPDATE (markSubscriptionExpiry) plus a SELECT. The subscription
// row now is cached for a short time and the allow/deny decision is still
// re-evaluated against the current time on every request, so an expiry or
// grace period is noticed on time. The database is only touched again when:
//   - the cache entry is older than SUBSCRIPTION_CACHE_TTL_MS, or
//   - the cached row has just crossed an expiry boundary (needs the UPDATE), or
//   - something in this process changed subscriptions (cache cleared).
// SUBSCRIPTION_CACHE_TTL_MS=0 turns the cache off.
// ─────────────────────────────────────────────────────────────────────────
const SUBSCRIPTION_CACHE_TTL_MS =
  process.env.SUBSCRIPTION_CACHE_TTL_MS !== undefined && process.env.SUBSCRIPTION_CACHE_TTL_MS !== ''
    && Number.isFinite(Number(process.env.SUBSCRIPTION_CACHE_TTL_MS))
    ? Number(process.env.SUBSCRIPTION_CACHE_TTL_MS)
    : 30_000;
const guardCache = new TtlCache({ ttlMs: SUBSCRIPTION_CACHE_TTL_MS });

function invalidateSubscriptionCache() {
  guardCache.clear();
}

// Mirrors the WHERE clause of markSubscriptionExpiry(): true when that UPDATE
// would now change this row to 'expired'.
function rowNeedsExpiryMark(row, now = new Date()) {
  if (!row || (row.status !== 'active' && row.status !== 'grace')) return false;
  const boundary = row.grace_ends_at || row.ends_at;
  if (!boundary) return false;
  return new Date(boundary) < now;
}

async function getSubscriptionForGuard(accountId) {
  const key = String(accountId);
  const cached = guardCache.get(key);
  if (cached !== undefined && !rowNeedsExpiryMark(cached)) {
    return cached;
  }
  const fresh = await getStoreSubscription(accountId);
  guardCache.set(key, fresh);
  return fresh;
}

// Wraps a function that changes subscriptions so the guard cache is cleared
// after it finishes (the transaction has committed by then).
function clearGuardCacheAfter(fn) {
  return async function wrapped(...args) {
    try {
      return await fn.apply(this, args);
    } finally {
      invalidateSubscriptionCache();
    }
  };
}

async function getPlans() {
  const { rows } = await pool.query(
    `SELECT id, code, name, description, monthly_amount, annual_amount, currency, is_active, metadata
     FROM subscription_plans
     WHERE is_active = true
     ORDER BY monthly_amount ASC`
  );
  return rows.map((row) => ({ ...row, rank: packageRank(row.code) }));
}

/** Features and limits for the store's package. An unknown plan stays open so a new feature is not locked by accident. */
async function getEntitlements(storeId, user) {
  const access = storeId ? await ensureSubscriptionAccess(storeId) : { subscription: null };
  const sub = access.subscription || null;
  const code = sub?.plan_code || null;
  const known = !!(code && PACKAGE_CATALOG[code]);
  return {
    planCode: code,
    planName: sub?.plan_name || null,
    cycle: sub?.current_cycle || null,
    status: sub?.status || null,
    features: known ? [...featureSet(code)] : allAssignedFeatures(),
    limits: known ? limitsFor(code) : { users: 999, stores: 999 },
    developer: isDeveloper(user),
    open: !known,
  };
}

async function getStoreSubscription(accountId) {
  await markSubscriptionExpiry(accountId);

  const { rows } = await pool.query(
    `SELECT ss.id, ss.account_id, ss.status, ss.current_cycle, ss.starts_at, ss.ends_at, ss.grace_ends_at,
            ss.last_payment_at, ss.cancelled_at, ss.auto_renew,
            sp.id AS plan_id, sp.code AS plan_code, sp.name AS plan_name,
            sp.monthly_amount, sp.annual_amount, sp.currency
     FROM store_subscriptions ss
     LEFT JOIN subscription_plans sp ON sp.id = ss.plan_id
     WHERE ss.account_id = $1
     ORDER BY ss.updated_at DESC NULLS LAST, ss.created_at DESC
     LIMIT 1`,
    [accountId]
  );

  return rows[0] || null;
}

async function getStoreTransactionHistory(accountId, limit = 100) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const { rows } = await pool.query(
    `SELECT st.id, st.status, st.billing_cycle, st.amount, st.currency, st.payment_method,
            st.phone_number, st.provider, st.provider_reference, st.request_id,
            st.checkout_url, st.paid_at, st.failed_reason, st.raw_request, st.created_at,
            sp.code AS plan_code, sp.name AS plan_name
     FROM subscription_transactions st
     LEFT JOIN subscription_plans sp ON sp.id = st.plan_id
     WHERE st.account_id = $1
     ORDER BY st.created_at DESC
     LIMIT $2`,
    [accountId, safeLimit]
  );

  return rows;
}

async function getTransactionSnapshot(transactionId) {
  const { rows } = await pool.query(
    `SELECT st.id, st.account_id, st.store_id, st.subscription_id, st.status, st.billing_cycle, st.amount, st.currency,
            st.payment_method, st.phone_number, st.provider, st.provider_reference,
            st.provider_transaction_id, st.request_id, st.checkout_url, st.paid_at,
            st.failed_reason, st.raw_request, st.created_at, st.updated_at,
            sp.code AS plan_code, sp.name AS plan_name
     FROM subscription_transactions st
     LEFT JOIN subscription_plans sp ON sp.id = st.plan_id
     WHERE st.id = $1
     LIMIT 1`,
    [transactionId]
  );

  return rows[0] || null;
}

async function emitSubscriptionPaymentUpdate({
  accountId,
  storeId,
  transactionId,
  status,
  eventId = null,
  source,
}) {
  try {
    const [subscription, transaction] = await Promise.all([
      getStoreSubscription(accountId),
      getTransactionSnapshot(transactionId),
    ]);

    const payload = {
      eventId,
      source,
      accountId,
      storeId,
      status,
      transaction,
      subscription,
      processedAt: new Date().toISOString(),
    };

    emitToUser(accountId, 'subscriptionPaymentUpdated', payload);

    if (storeId) {
      emitToStore(storeId, 'subscriptionPaymentUpdated', payload);
    }
  } catch (error) {
    console.error('Emit subscription payment update error:', error.message);
  }
}

function quotePrepaidMonths(monthlyAmount, months) {
  const count = Math.min(24, Math.max(1, Math.round(Number(months) || 1)));
  const gross = (Number(monthlyAmount) || 0) * count;
  const rate = count >= 24 ? 0.2 : count >= 12 ? 0.15 : count >= 6 ? 0.1 : 0;
  const discount = Math.round(gross * rate);
  return { months: count, gross, rate, discount, amount: gross - discount };
}

/** A year is the monthly price times 12, then 15% off. No separate maintenance fee. */
function quoteAnnual(monthlyAmount) {
  const gross = (Number(monthlyAmount) || 0) * 12;
  const rate = 0.15;
  const discount = Math.round(gross * rate);
  return { months: 12, gross, rate, discount, amount: gross - discount };
}

function planMetadata(plan) {
  const raw = plan?.metadata;
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) || {}; } catch { return {}; }
  }
  return {};
}

/** Lifetime is a one-time licence. Maintenance is the yearly fee after that, and nothing else. */
function quoteFixed(plan, cycle) {
  const meta = planMetadata(plan);
  const amount = Number(cycle === 'lifetime' ? meta.lifetimeAmount : meta.maintenanceAmount) || 0;
  return { months: 12, gross: amount, rate: 0, discount: 0, amount };
}

async function createCheckout({
  storeId,
  userId,
  planCode,
  billingCycle,
  months,
  phoneNumber,
  customerName,
  customerEmail,
}) {
  const cycle = normalizeBillingCycle(billingCycle);
  const normalizedPhoneNumber = normalizePhoneNumber(phoneNumber);

  const planResult = await pool.query(
    `SELECT id, code, name, monthly_amount, annual_amount, currency, is_active, metadata
     FROM subscription_plans
     WHERE code = $1 AND is_active = true
     LIMIT 1`,
    [planCode]
  );

  if (planResult.rows.length === 0) {
    fail('PLAN_NOT_FOUND', 'Subscription plan not found');
  }

  const plan = planResult.rows[0];
  let quoted;
  let amount;
  let prepaidMonths;
  const requestId = crypto.randomUUID();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const storeResult = await client.query(
      'SELECT id, name FROM stores WHERE id = $1 LIMIT 1',
      [storeId]
    );

    if (storeResult.rows.length === 0) {
      const err = new Error('Store not found');
      err.code = 'STORE_NOT_FOUND';
      throw err;
    }

    // Lock the current subscription row to avoid concurrent checkout races.
    const currentSubscription = await client.query(
      'SELECT id, plan_id, status, current_cycle, ends_at FROM store_subscriptions WHERE account_id = $1 FOR UPDATE',
      [storeId]
    );
    const held = currentSubscription.rows[0] || null;
    const currentPlan = held?.plan_id
      ? (await client.query('SELECT id, code, metadata FROM subscription_plans WHERE id = $1', [held.plan_id])).rows[0]
      : null;
    const change = quotePackageChange({ cycle, plan, held, currentPlan });
    if (change.error) fail(change.error, change.error);
    quoted = change.amount != null
      ? { months: change.months, gross: change.gross, rate: change.rate, discount: change.discount, amount: change.amount, upgrade: true }
      : (cycle === 'annual'
        ? quoteAnnual(plan.monthly_amount)
        : (cycle === 'lifetime' || cycle === 'maintenance')
          ? quoteFixed(plan, cycle)
          : quotePrepaidMonths(plan.monthly_amount, cycle === 'quarterly' ? 3 : months));
    if (change.upgrade) quoted.upgrade = true;
    if ((cycle === 'lifetime' || cycle === 'maintenance') && quoted.amount <= 0 && !quoted.upgrade) {
      fail('PLAN_NOT_FOUND', 'This package has no price for that option');
    }
    amount = quoted.amount;
    prepaidMonths = quoted.months;
    if (amount > 0 && !normalizedPhoneNumber) {
      fail('PHONE_REQUIRED', 'Phone number is required');
    }

    let subscriptionId;
    const deferPlan = cycle === 'lifetime' || cycle === 'maintenance' || quoted.upgrade === true;
    if (!held) {
      const createdSub = await client.query(
        `INSERT INTO store_subscriptions (account_id, plan_id, status, current_cycle, created_by, updated_by)
         VALUES ($1, $2, 'inactive', $3, $4, $4)
         RETURNING id`,
        [storeId, deferPlan ? null : plan.id, deferPlan ? null : cycle, userId]
      );
      subscriptionId = createdSub.rows[0].id;
    } else {
      subscriptionId = held.id;
      if (!deferPlan) {
        await client.query(
          `UPDATE store_subscriptions
           SET plan_id = $1, current_cycle = $2, updated_by = $3, updated_at = NOW()
           WHERE id = $4`,
          [plan.id, cycle, userId, subscriptionId]
        );
      }
    }

    const createdTransaction = await client.query(
      `INSERT INTO subscription_transactions (
          account_id, store_id, subscription_id, plan_id, billing_cycle, amount, currency,
          status, phone_number, request_id, created_by, raw_request
        )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'initiated', $8, $9, $10, $11)
       RETURNING *`,
      [
        storeId,
        storeId,
        subscriptionId,
        plan.id,
        cycle,
        amount,
        plan.currency || 'TZS',
        normalizedPhoneNumber,
        requestId,
        userId,
        JSON.stringify({
          planCode: plan.code,
          billingCycle: cycle,
          months: prepaidMonths,
          gross: quoted.gross,
          discount: quoted.discount,
          discountRate: quoted.rate,
          upgrade: quoted.upgrade === true,
          fromPlan: currentPlan?.code || null,
        }),
      ]
    );

    const transactionId = createdTransaction.rows[0].id;
    if (amount <= 0 && quoted.upgrade) {
      await applySuccessfulPayment({
        client,
        transaction: createdTransaction.rows[0],
        providerReference: 'upgrade',
        paymentMethod: 'upgrade',
        rawResponse: { upgrade: true },
      });
      await client.query('COMMIT');
      return {
        upgraded: true,
        transactionId,
        requestId,
        amount: 0,
        currency: plan.currency || 'TZS',
        billingCycle: cycle,
        plan,
      };
    }
    const orderReference = createdTransaction.rows[0].phone_number;

    await logPaymentEvent(client, {
      userId,
      storeId,
      action: 'subscription_payment_initiated',
      payload: {
        transactionId,
        planCode: plan.code,
        billingCycle: cycle,
        amount,
      },
    });

    await client.query('COMMIT');

    let clickPesaResponse;
    try {
      clickPesaResponse = await initiateCheckout(
        {
          amount,
          currency: plan.currency || 'TZS',
          customer_name: customerName,
          customer_email: customerEmail,
          phoneNumber: normalizedPhoneNumber,
          orderReference: generateRef(),
          merchant_reference: requestId,
          fetchSenderDetails: false,
          description: `${plan.name} ${cycle} subscription`,
          metadata: {
            store_id: storeId,
            account_id: storeId,
            plan_code: plan.code,
            billing_cycle: cycle,
            transaction_id: transactionId,
          },
        },
        { idempotencyKey: requestId }
      );
    } catch (error) {
      await pool.query(
        `UPDATE subscription_transactions
         SET status = 'failed', failed_reason = $1, updated_at = NOW()
         WHERE id = $2`,
        [error.message, transactionId]
      );

      await pool.query(
        `INSERT INTO system_logs (user_id, action, description, store_id)
         VALUES ($1, $2, $3, $4)`,
        [
          userId,
          'subscription_payment_failed',
          JSON.stringify({ transactionId, reason: error.message }),
          storeId,
        ]
      );

      throw error;
    }
    const providerReference = clickPesaResponse?.orderReference || null;

    const providerTransactionId = clickPesaResponse?.id || providerReference;

    await pool.query(
      `UPDATE subscription_transactions
       SET status = 'pending',
           provider_reference = $1,
           provider_transaction_id = $2,
           raw_response = $3,
           updated_at = NOW()
       WHERE id = $4`,
      [providerReference, providerTransactionId, clickPesaResponse, transactionId]
    );

    return {
      transactionId,
      requestId,
      providerReference,
      providerTransactionId,
      amount,
      currency: plan.currency || 'TZS',
      billingCycle: cycle,
      plan,
      providerResponse: clickPesaResponse,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function applySuccessfulPayment({
  client,
  transaction,
  providerReference,
  paymentMethod,
  rawResponse,
}) {
  if (transaction.status === 'paid') {
    return { alreadyPaid: true };
  }

  let paidMonths = 1;
  let isUpgrade = false;
  try {
    const raw = typeof transaction.raw_request === 'string' ? JSON.parse(transaction.raw_request) : transaction.raw_request;
    const n = Math.round(Number(raw?.months));
    if (n >= 1 && n <= 24) paidMonths = n;
    isUpgrade = raw?.upgrade === true;
  } catch { /* older payments have no month count */ }
  const isLifetime = transaction.billing_cycle === 'lifetime';
  const isMaintenance = transaction.billing_cycle === 'maintenance';
  const durationMonths =
    isLifetime || isMaintenance
      ? 12
      : transaction.billing_cycle === 'annual'
        ? 12
        : transaction.billing_cycle === 'quarterly'
          ? 3
          : paidMonths;
  const storedCycle = isMaintenance ? 'lifetime' : transaction.billing_cycle;

  const existingSubResult = await client.query(
    `SELECT * FROM store_subscriptions
     WHERE account_id = $1
     FOR UPDATE`,
    [transaction.account_id]
  );

  const existingSub = existingSubResult.rows[0] || null;

  let baseDate = new Date();
  if (existingSub?.status === 'active' && existingSub?.ends_at) {
    const existingEnd = new Date(existingSub.ends_at);
    if (existingEnd > baseDate) {
      baseDate = existingEnd;
    }
  }

  const startsAt = new Date();
  const endsAt = new Date(baseDate);
  endsAt.setMonth(endsAt.getMonth() + durationMonths);

  const graceEndsAt = new Date(endsAt);
  graceEndsAt.setDate(graceEndsAt.getDate() + Math.max(GRACE_DAYS, 0));

  // A lifetime upgrade keeps the maintenance anniversary. The new package's fee applies at the next maintenance payment.
  if (isUpgrade && isLifetime && existingSub?.ends_at && new Date(existingSub.ends_at) > new Date()) {
    endsAt.setTime(new Date(existingSub.ends_at).getTime());
    if (existingSub.grace_ends_at) graceEndsAt.setTime(new Date(existingSub.grace_ends_at).getTime());
  }

  let subscriptionId = existingSub?.id;
  if (!subscriptionId) {
    const createdSub = await client.query(
      `INSERT INTO store_subscriptions (
        account_id, plan_id, status, current_cycle, starts_at, ends_at, grace_ends_at,
        last_payment_at, created_by, updated_by
      ) VALUES ($1, $2, 'active', $3, $4, $5, $6, NOW(), $7, $7)
      RETURNING id`,
      [
        transaction.account_id,
        transaction.plan_id,
        storedCycle,
        startsAt,
        endsAt,
        graceEndsAt,
        transaction.created_by,
      ]
    );
    subscriptionId = createdSub.rows[0].id;
  } else {
    await client.query(
      `UPDATE store_subscriptions
       SET plan_id = $1,
           status = 'active',
           current_cycle = $2,
           starts_at = CASE WHEN starts_at IS NULL THEN $3 ELSE starts_at END,
           ends_at = $4,
           grace_ends_at = $5,
           last_payment_at = NOW(),
           cancelled_at = NULL,
           cancelled_reason = NULL,
           updated_at = NOW(),
           updated_by = $6
       WHERE id = $7`,
      [
        transaction.plan_id,
        storedCycle,
        startsAt,
        endsAt,
        graceEndsAt,
        transaction.created_by,
        subscriptionId,
      ]
    );
  }

  await client.query(
    `UPDATE subscription_transactions
     SET status = 'paid',
         paid_at = NOW(),
         provider_reference = COALESCE($1, provider_reference),
         payment_method = COALESCE($2, payment_method),
         raw_response = $3,
         failed_reason = NULL,
         subscription_id = $4,
         updated_at = NOW()
     WHERE id = $5`,
    [providerReference, paymentMethod, rawResponse || null, subscriptionId, transaction.id]
  );

  await logPaymentEvent(client, {
    userId: transaction.created_by,
    storeId: transaction.store_id,
    action: 'subscription_payment_success',
    payload: {
      transactionId: transaction.id,
      subscriptionId,
      status: 'active',
      endsAt,
    },
  });

  const subscriptionSnapshot = await client.query(
    `SELECT ss.*, sp.name AS plan_name, sp.code AS plan_code
     FROM store_subscriptions ss
     LEFT JOIN subscription_plans sp ON sp.id = ss.plan_id
     WHERE ss.id = $1
     LIMIT 1`,
    [subscriptionId]
  );

  return { alreadyPaid: false, subscriptionId, endsAt, subscription: subscriptionSnapshot.rows[0] || null };
}

async function markFailedPayment({ client, transaction, normalizedStatus, rawResponse }) {
  await client.query(
    `UPDATE subscription_transactions
     SET status = $1,
         raw_response = $2,
         failed_reason = COALESCE($3, failed_reason),
         updated_at = NOW()
     WHERE id = $4`,
    [
      ['failed', 'expired', 'cancelled'].includes(normalizedStatus) ? normalizedStatus : 'failed',
      rawResponse || null,
      rawResponse?.message || rawResponse?.error || null,
      transaction.id,
    ]
  );

  await logPaymentEvent(client, {
    userId: transaction.created_by,
    storeId: transaction.store_id,
    action: 'subscription_payment_failed',
    payload: {
      transactionId: transaction.id,
      status: normalizedStatus,
      reason: rawResponse?.message || rawResponse?.error || null,
    },
  });
}

function formatSubscriptionSuccessMessage(subscription, transaction) {
  const planName = subscription?.plan_name.toUpperCase();
  const expiryDate = subscription?.ends_at ? new Date(subscription.ends_at).toLocaleDateString('en-GB') : 'N/A';
  const amount = Number(transaction.amount || 0).toLocaleString('en-TZ', {
    maximumFractionDigits: 0,
  });

  const message = t('subscription_payment_success', {
    amount,
    currency: transaction.currency || 'TZS',
    planName,
    expiryDate,
  });
  return message;
}

async function sendSubscriptionSuccessNotification({ subscription, transaction }) {
  const phone = normalizePhoneNumber(transaction.phone_number);
  if (!phone) {
    return { success: false, skipped: true, reason: 'missing_phone' };
  }

  const message = formatSubscriptionSuccessMessage(subscription, transaction);
  const result = await smsService.send(phone, message);

  if (!result.success) {
    await pool.query(
      `INSERT INTO system_logs (user_id, action, description, store_id)
       VALUES ($1, $2, $3, $4)`,
      [
        transaction.created_by || null,
        'subscription_notification_failed',
        JSON.stringify({ transactionId: transaction.id, phone, error: result.error }),
        transaction.store_id,
      ]
    );
  } else {
    await pool.query(
      `INSERT INTO system_logs (user_id, action, description, store_id)
       VALUES ($1, $2, $3, $4)` ,
      [
        transaction.created_by || null,
        'subscription_notification_sent',
        JSON.stringify({ transactionId: transaction.id, phone, gateway: result.gateway || null }),
        transaction.store_id,
      ]
    );
  }

  return result;
}

function formatSubscriptionFailureMessage(subscription, transaction) {
  const planName = subscription?.plan_name.toUpperCase();
  const expiryDate = subscription?.ends_at ? new Date(subscription.ends_at).toLocaleDateString('en-GB') : 'N/A';
  const amount = Number(transaction.amount || 0).toLocaleString('en-TZ', {
    maximumFractionDigits: 0,
  });

  const message = t('subscription_payment_failed', {
    amount,
    currency: transaction.currency || 'TZS',
    planName,
    expiryDate,
  });
  return message;
}

async function sendSubscriptionFailureNotification({ subscription, transaction }) {
  const phone = normalizePhoneNumber(transaction.phone_number);
  if (!phone) {
    return { success: false, skipped: true, reason: 'missing_phone' };
  }

  const message = formatSubscriptionFailureMessage(subscription, transaction);
  const result = await smsService.send(phone, message);

  if (!result.success) {
    await pool.query(
      `INSERT INTO system_logs (user_id, action, description, store_id)
       VALUES ($1, $2, $3, $4)`,
      [
        transaction.created_by || null,
        'subscription_notification_failed',
        JSON.stringify({ transactionId: transaction.id, phone, error: result.error }),
        transaction.store_id,
      ]
    );
  } else {
    await pool.query(
      `INSERT INTO system_logs (user_id, action, description, store_id)
       VALUES ($1, $2, $3, $4)` ,
      [
        transaction.created_by || null,
        'subscription_notification_sent',
        JSON.stringify({ transactionId: transaction.id, phone, gateway: result.gateway || null }),
        transaction.store_id,
      ]
    );
  }

  return result;
}

const webhookLooks = new Map();
async function processWebhook(payload) {
  const eventId = payload?.data?.id;
  const eventType = payload?.event;
  const normalizedStatus = normalizePaymentStatus(payload?.data?.status);

  const webhookInsert = await pool.query(
    `INSERT INTO payment_webhook_events (provider, event_id, event_type, payload)
     VALUES ('clickpesa', $1, $2, $3)
     ON CONFLICT (provider, event_id) DO NOTHING
     RETURNING id`,
    [eventId, eventType, payload || {}]
  );

  if (webhookInsert.rows.length === 0) {
    return { duplicate: true, eventId };
  }

  const transactionRef = payload?.data?.orderReference || null;

  if (!transactionRef) {
    await pool.query(
      `UPDATE payment_webhook_events
       SET status = 'failed', error_message = 'Missing transaction reference', processed_at = NOW()
       WHERE provider = 'clickpesa' AND event_id = $1`,
      [eventId]
    );
    return { eventId, processed: false, reason: 'missing_reference' };
  }

  // The webhook is only a TRIGGER. Anybody can POST to this public address, so nothing in the notice is trusted (its status least of all):
  // the real status is always read from ClickPesa by reconcileTransaction(). (The original applied the payment straight from the
  // notice, so a forged "paid" notice for a known transaction id gave a free subscription.)
  const found = await pool.query(
    `SELECT id FROM subscription_transactions
     WHERE id::text = $1 OR request_id = $1 OR provider_reference = $1
     ORDER BY created_at DESC LIMIT 1`,
    [transactionRef]
  );
  if (found.rows.length === 0) {
    await pool.query(
      `UPDATE payment_webhook_events SET status = 'failed', error_message = 'Transaction not found', processed_at = NOW()
       WHERE provider = 'clickpesa' AND event_id = $1`,
      [eventId]
    );
    return { eventId, processed: false, reason: 'transaction_not_found' };
  }
  const transactionId = found.rows[0].id;
  // do not let a stream of notices hammer the payment provider: one look per transaction every 5 seconds
  const last = webhookLooks.get(transactionId) || 0;
  if (Date.now() - last < 5000) {
    await pool.query("UPDATE payment_webhook_events SET status = 'processed', processed_at = NOW() WHERE provider = 'clickpesa' AND event_id = $1", [eventId]);
    return { eventId, processed: false, reason: 'throttled' };
  }
  webhookLooks.set(transactionId, Date.now());
  try {
    const verified = await reconcileTransaction(transactionId);
    await pool.query("UPDATE payment_webhook_events SET status = 'processed', processed_at = NOW() WHERE provider = 'clickpesa' AND event_id = $1", [eventId]);
    return { eventId, processed: true, status: verified.status };
  } catch (error) {
    await pool.query("UPDATE payment_webhook_events SET status = 'failed', error_message = $2, processed_at = NOW() WHERE provider = 'clickpesa' AND event_id = $1", [eventId, String(error.message).slice(0, 300)]);
    throw error;
  }
}

async function reconcileTransaction(transactionId) {
  const result = await pool.query(
    `SELECT * FROM subscription_transactions WHERE id = $1 LIMIT 1`,
    [transactionId]
  );

  if (result.rows.length === 0) {
    const err = new Error('Transaction not found');
    err.code = 'TX_NOT_FOUND';
    throw err;
  }

  const transaction = result.rows[0];
  if (transaction.status === 'paid') {
    return { status: 'paid', alreadyPaid: true };
  }

  const verificationReference =
    transaction.provider_transaction_id ||
    transaction.provider_reference;

  const verifyResponse = await verifyTransaction({
    transaction_id: verificationReference,
    reference: verificationReference,
    merchant_reference: transaction.request_id,
    external_reference: transaction.id,
  });

  const status = normalizePaymentStatus(
    verifyResponse?.status || verifyResponse?.payment_status || verifyResponse?.data?.status
  );

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let paymentResult = null;

    const lockedTransaction = await client.query(
      'SELECT * FROM subscription_transactions WHERE id = $1 FOR UPDATE',
      [transactionId]
    );

    if (lockedTransaction.rows.length === 0) {
      throw new Error('Transaction not found during verification');
    }

    if (status === 'paid') {
      paymentResult = await applySuccessfulPayment({
        client,
        transaction: lockedTransaction.rows[0],
        providerReference:
          verifyResponse?.transaction_id || verifyResponse?.reference || transaction.provider_reference,
        paymentMethod: verifyResponse?.payment_method || verifyResponse?.channel || null,
        rawResponse: verifyResponse,
      });
    } else {
      await markFailedPayment({
        client,
        transaction: lockedTransaction.rows[0],
        normalizedStatus: status,
        rawResponse: verifyResponse,
      });
    }

    await client.query('COMMIT');

    await emitSubscriptionPaymentUpdate({
      accountId: transaction.account_id,
      storeId: transaction.store_id,
      transactionId: transaction.id,
      status,
      source: 'reconcile',
    });

    if (status === 'paid') {
      try {
        await sendSubscriptionSuccessNotification({
          subscription: (await getStoreSubscription(transaction.account_id)) || paymentResult?.subscription || null,
          transaction,
        });
      } catch (notifyError) {
        console.error('Subscription SMS notification error:', notifyError.message);
      }
    }

    return {
      status,
      verified: true,
      providerResponse: verifyResponse,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function ensureSubscriptionAccess(accountId) {
  const subscription = await getSubscriptionForGuard(accountId);
  if (!subscription) {
    return {
      allowed: false,
      reason: 'no_subscription',
      subscription: null,
    };
  }

  const now = new Date();
  const endsAt = subscription.ends_at ? new Date(subscription.ends_at) : null;
  const graceEndsAt = subscription.grace_ends_at ? new Date(subscription.grace_ends_at) : null;

  if (subscription.status === 'active') {
    if (endsAt && endsAt < now) {
      if (graceEndsAt && graceEndsAt > now) {
        await pool.query(
          `UPDATE store_subscriptions
           SET status = 'grace', updated_at = NOW()
           WHERE account_id = $1`,
          [accountId]
        );
        invalidateSubscriptionCache();
        return {
          allowed: true,
          reason: 'grace',
          subscription: { ...subscription, status: 'grace' },
        };
      }
      await pool.query(
        `UPDATE store_subscriptions
         SET status = 'expired', updated_at = NOW()
         WHERE account_id = $1`,
        [accountId]
      );
      invalidateSubscriptionCache();
      return {
        allowed: false,
        reason: 'expired',
        subscription: { ...subscription, status: 'expired' },
      };
    }

    return { allowed: true, reason: 'active', subscription };
  }

  if (subscription.status === 'grace' && graceEndsAt && graceEndsAt > now) {
    return { allowed: true, reason: 'grace', subscription };
  }

  return {
    allowed: false,
    reason: subscription.status || 'inactive',
    subscription,
  };
}

const MANUAL_METHODS = ['cash', 'bank_transfer', 'mobile_money', 'other'];

async function listManualSubscriptionStores() {
  const { rows } = await pool.query(
    `SELECT s.id, s.name, s.store_code,
            u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
            ss.status, ss.current_cycle, ss.starts_at, ss.ends_at, ss.grace_ends_at, ss.last_payment_at,
            sp.code AS plan_code, sp.name AS plan_name, sp.monthly_amount, sp.currency
     FROM stores s
     LEFT JOIN users u ON u.id = s.owner_id
     LEFT JOIN store_subscriptions ss ON ss.account_id = s.id
     LEFT JOIN subscription_plans sp ON sp.id = ss.plan_id
     ORDER BY s.name ASC`
  );
  return rows;
}

/**
 * A payment taken outside ClickPesa (cash, bank, mobile money). Records a paid
 * transaction and extends the store with the same month and discount rules as checkout.
 */
async function recordManualSubscription({
  storeId,
  userId,
  planCode,
  billingCycle,
  months,
  paymentMethod,
  reference,
  phoneNumber,
  note,
}) {
  const cycle = normalizeBillingCycle(billingCycle);
  const method = String(paymentMethod || '').trim();
  const ref = String(reference || '').trim();
  const phone = normalizePhoneNumber(phoneNumber);
  const remark = String(note || '').trim().slice(0, 500);

  if (!MANUAL_METHODS.includes(method)) {
    const err = new Error('Choose how this outside payment was received');
    err.code = 'INVALID_METHOD';
    throw err;
  }
  if (ref.length < 3 || ref.length > 80) {
    const err = new Error('Enter the receipt or transfer reference');
    err.code = 'REFERENCE_REQUIRED';
    throw err;
  }
  if (phone && !/^\d{9,15}$/.test(phone)) {
    const err = new Error('Phone number is not valid');
    err.code = 'PHONE_INVALID';
    throw err;
  }

  const planResult = await pool.query(
    `SELECT id, code, name, monthly_amount, annual_amount, currency, is_active, metadata
     FROM subscription_plans
     WHERE code = $1 AND is_active = true
     LIMIT 1`,
    [planCode]
  );
  if (planResult.rows.length === 0) {
    fail('PLAN_NOT_FOUND', 'Subscription plan not found');
  }
  const plan = planResult.rows[0];
  const held = await pool.query(
    'SELECT plan_id, status, current_cycle, ends_at FROM store_subscriptions WHERE account_id = $1 LIMIT 1',
    [storeId]
  );
  const current = held.rows[0] || null;
  const currentPlan = current?.plan_id
    ? (await pool.query('SELECT id, code, metadata FROM subscription_plans WHERE id = $1', [current.plan_id])).rows[0]
    : null;
  const change = quotePackageChange({ cycle, plan, held: current, currentPlan });
  if (change.error) fail(change.error, change.error);
  const quoted = change.amount != null
    ? { months: change.months, gross: change.gross, rate: change.rate, discount: change.discount, amount: change.amount, upgrade: true }
    : (cycle === 'annual'
      ? quoteAnnual(plan.monthly_amount)
      : (cycle === 'lifetime' || cycle === 'maintenance')
        ? quoteFixed(plan, cycle)
        : quotePrepaidMonths(plan.monthly_amount, months));
  if (change.upgrade) quoted.upgrade = true;
  if ((cycle === 'lifetime' || cycle === 'maintenance') && quoted.amount <= 0 && !quoted.upgrade) {
    fail('PLAN_NOT_FOUND', 'This package has no price for that option');
  }
  const requestId = crypto.randomUUID();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const storeResult = await client.query('SELECT id, name FROM stores WHERE id = $1 LIMIT 1', [storeId]);
    if (storeResult.rows.length === 0) {
      const err = new Error('Store not found');
      err.code = 'STORE_NOT_FOUND';
      throw err;
    }

    const current = await client.query(
      'SELECT id FROM store_subscriptions WHERE account_id = $1 FOR UPDATE',
      [storeId]
    );
    const subscriptionId = current.rows[0]?.id || null;

    const created = await client.query(
      `INSERT INTO subscription_transactions (
          account_id, store_id, subscription_id, plan_id, provider, billing_cycle, amount, currency,
          status, payment_method, phone_number, request_id, provider_reference, created_by, raw_request
        )
       VALUES ($1, $2, $3, $4, 'manual', $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        storeId,
        storeId,
        subscriptionId,
        plan.id,
        cycle,
        quoted.amount,
        plan.currency || 'TZS',
        method,
        phone || null,
        requestId,
        ref,
        userId,
        JSON.stringify({
          planCode: plan.code,
          billingCycle: cycle,
          months: quoted.months,
          gross: quoted.gross,
          discount: quoted.discount,
          discountRate: quoted.rate,
          source: 'manual',
          note: remark || null,
          upgrade: quoted.upgrade === true,
          fromPlan: currentPlan?.code || null,
        }),
      ]
    );

    const applied = await applySuccessfulPayment({
      client,
      transaction: created.rows[0],
      providerReference: ref,
      paymentMethod: method,
      rawResponse: { source: 'manual', note: remark || null },
    });

    await logPaymentEvent(client, {
      userId,
      storeId,
      action: 'record_manual_subscription',
      payload: {
        store: storeResult.rows[0].name,
        plan: plan.name,
        months: quoted.months,
        amount: quoted.amount,
        currency: plan.currency || 'TZS',
        payment_method: method,
        reference: ref,
        note: remark || null,
        ends_at: applied.endsAt,
      },
    });

    await client.query('COMMIT');

    await emitSubscriptionPaymentUpdate({
      accountId: storeId,
      storeId,
      transactionId: created.rows[0].id,
      status: 'paid',
      source: 'manual',
    });

    if (phone) {
      try {
        await sendSubscriptionSuccessNotification({
          subscription: applied.subscription,
          transaction: { ...created.rows[0], phone_number: phone, amount: quoted.amount, currency: plan.currency || 'TZS' },
        });
      } catch (notifyError) {
        console.error('Manual subscription SMS error:', notifyError.message);
      }
    }

    return { subscription: applied.subscription, quote: quoted, transactionId: created.rows[0].id };
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      const err = new Error('This payment reference is already recorded');
      err.code = 'DUPLICATE_REFERENCE';
      throw err;
    }
    throw error;
  } finally {
    client.release();
  }
}

export { ensureSubscriptionAccess };

export default {
  getPlans,
  getEntitlements,
  getStoreSubscription,
  getStoreTransactionHistory,
  createCheckout: clearGuardCacheAfter(createCheckout),
  processWebhook: clearGuardCacheAfter(processWebhook),
  reconcileTransaction: clearGuardCacheAfter(reconcileTransaction),
  listManualSubscriptionStores,
  recordManualSubscription: clearGuardCacheAfter(recordManualSubscription),
  ensureSubscriptionAccess,
  invalidateSubscriptionCache,
};
