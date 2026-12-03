// WISDOM challenges: Reading Is a Flex: The 2027 Literacy Challenge and later
// 4Ws challenges.
//
// Three audiences, three routers:
//  * Public (/api/public/challenges): the challenge page, price quotes and
//    registration. No participant data is ever public.
//  * Households (/api/household): the adult who registered signs in with an
//    emailed link (no password) and manages their readers, logs reading and
//    sees progress, achievements and medal status. Readers have no login.
//  * WRTS administrators (/api/platform/challenges): behind the admin center's
//    gate (platform administrator with two-step verification). Rules, packages,
//    codes, inventory, fulfillment and reports. Viewing or exporting personal
//    data is audit-logged.
//
// Youth safeguards: readers are a first name or nickname and an age band. A
// parent or guardian consents for every reader under 18. Readers are never sent
// to HubSpot, never listed publicly and can't message anyone.
//
// Proprietary and confidential. © We Run These Streetz LLC.

import { Router } from 'express';
import { log } from './log.js';
import { audit } from './audit.js';
import { platformGate } from './platform.js';
import { newId, randomToken, sha256, parseCookies, EMAIL_RE, str, rateLimit } from './security.js';
import { getIntegration, ensureHubSpotProperties, upsertHubSpotContacts, HUBSPOT_CHALLENGE_PROPERTIES } from './integrations.js';
import { createChallengeCheckout } from './stripe.js';
import {
  validateRules, validateEntry, computeProgress, describeRules, priceOrder, todayIn,
  validateDisplayName, AGE_BANDS, GUARDIAN_CONSENT_VERSION, TEMPLATES, UNITS,
} from '../src/domain/challengeRules.js';

const COOKIE = 'eventos_household';
const SESSION_DAYS = 30;
const LOGIN_LINK_MINUTES = 30;
const WELCOME_LINK_HOURS = 72;
export const HOUSEHOLD_TERMS_VERSION = 'wisdom-terms-2026-12';
const PACKAGE_KINDS = ['individual', 'family', 'organization'];
const CODE_KINDS = ['percent', 'amount', 'seat'];
const CHALLENGE_STATUSES = ['draft', 'published', 'closed', 'archived'];
const FULFILLMENT_STATUSES = ['waiting_stock', 'allocated', 'shipped', 'delivered', 'picked_up', 'canceled'];
const DONE_FULFILLMENT = ['shipped', 'delivered', 'picked_up'];
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, error, status = 400, extra = {}) => res.status(status).json({ error, ...extra });
const toDate = (d) => (d == null ? null : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const iso = (d) => (d == null ? null : d instanceof Date ? d.toISOString() : String(d));
const parse = (s, fallback) => {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
};
const money = (c) => `$${(c / 100).toFixed(2)}`;
const inList = (prefix, ids) => ({ sql: ids.map((_, i) => `:${prefix}${i}`).join(','), params: Object.fromEntries(ids.map((id, i) => [`${prefix}${i}`, id])) });

// ---------- Rules (immutable per version, so cached) ----------

const rulesCache = new Map();
export async function rulesFor(db, challengeId, version) {
  const k = `${challengeId}:${version}`;
  if (rulesCache.has(k)) return rulesCache.get(k);
  const row = await db.one('SELECT rules FROM challenge_rule_versions WHERE challenge_id = :c AND version = :v', { c: challengeId, v: version });
  if (!row) throw new Error(`rules ${k} missing`);
  const rules = JSON.parse(row.rules);
  rulesCache.set(k, rules);
  return rules;
}

function settingsOf(c) {
  const s = parse(c.settings, {});
  return { fulfillment: { ship: s.fulfillment?.ship !== false, pickup: Boolean(s.fulfillment?.pickup) }, medalLabel: s.medalLabel || 'Finisher medal', pickupNote: s.pickupNote || '' };
}

export function registrationOpen(c, now = new Date()) {
  if (c.status !== 'published') return false;
  if (c.registration_opens_at && new Date(c.registration_opens_at) > now) return false;
  if (c.registration_closes_at && new Date(c.registration_closes_at) <= now) return false;
  return true;
}
const loggingOpen = (c) => ['published', 'closed'].includes(c.status);

function packageView(p) {
  return { id: p.id, kind: p.kind, name: p.name, description: p.description || '', priceCents: p.price_cents, seats: p.seats, includesMedal: Boolean(p.includes_medal), active: Boolean(p.active), sortOrder: p.sort_order };
}

async function publicView(db, c) {
  const rules = await rulesFor(db, c.id, c.rules_version);
  const pkgs = await db.query('SELECT * FROM challenge_packages WHERE challenge_id = :c AND active = 1 ORDER BY sort_order, price_cents', { c: c.id });
  const s = settingsOf(c);
  return {
    slug: c.slug,
    name: c.name,
    pillar: c.pillar,
    tagline: c.tagline || '',
    description: c.description || '',
    startsOn: toDate(c.starts_on),
    endsOn: toDate(c.ends_on),
    registrationClosesAt: iso(c.registration_closes_at),
    registrationOpen: registrationOpen(c),
    status: c.status,
    goal: describeRules(rules),
    rules: { metrics: rules.metrics, goals: rules.goals, completion: rules.completion, achievements: rules.achievements.map(({ key, label, description }) => ({ key, label, description })), logging: rules.logging },
    packages: pkgs.map(packageView),
    fulfillment: s.fulfillment,
    medalLabel: s.medalLabel,
    contactEmail: c.contact_email || null,
    ageBands: AGE_BANDS,
    guardianConsentVersion: GUARDIAN_CONSENT_VERSION,
    termsVersion: HOUSEHOLD_TERMS_VERSION,
  };
}

// ---------- Codes ----------

async function findCode(db, challengeId, raw) {
  const code = str(raw, 40).toUpperCase().replace(/\s+/g, '');
  if (!code) return null;
  const row = await db.one(
    `SELECT * FROM challenge_codes WHERE challenge_id = :c AND code = :k AND active = 1
        AND (starts_at IS NULL OR starts_at <= UTC_TIMESTAMP()) AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())`,
    { c: challengeId, k: code },
  );
  return row || false;
}
const codeForPricing = (row) => row && { kind: row.kind, percentOff: row.percent_off ?? 0, amountOffCents: row.amount_off_cents ?? 0, funding: row.funding };

function codeApplies(code, pkg) {
  if (!code) return null;
  if (code.package_id && code.package_id !== pkg.id) return 'This code is for a different package.';
  if (code.kind === 'seat' && pkg.kind === 'organization') return 'Seat codes can’t buy organization packages.';
  return null;
}

// ---------- Household sessions and sign-in links ----------

function cookieHeader(token, cfg, maxAgeSec) {
  const secure = cfg.publicUrl.startsWith('https://') ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/api/household; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

async function signInLink(db, cfg, household, { hours = null } = {}) {
  const token = randomToken();
  const minutes = hours ? hours * 60 : LOGIN_LINK_MINUTES;
  await db.query("INSERT INTO tokens (token_hash, kind, email, expires_at) VALUES (:h, 'household_login', :e, DATE_ADD(UTC_TIMESTAMP(), INTERVAL :m MINUTE))", { h: sha256(token), e: household.email, m: minutes });
  return `${cfg.publicUrl}/my#login=${token}`;
}

function householdSession(db) {
  return async (req, res, next) => {
    try {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token) {
        const row = await db.one(
          `SELECT h.* FROM household_sessions s JOIN households h ON h.id = s.household_id
            WHERE s.token_hash = :t AND s.expires_at > UTC_TIMESTAMP() AND h.status = 'active'`,
          { t: sha256(token) },
        );
        if (row) {
          req.household = row;
          req.householdToken = sha256(token);
        }
      }
      next();
    } catch (e) {
      next(e);
    }
  };
}
const requireHousehold = (req, res, next) => (req.household ? next() : bad(res, 'Sign in with the link we email you.', 401));

// ---------- HubSpot queue (adults with marketing consent only) ----------

/**
 * Queues the household's adult contact for HubSpot. Nothing is queued without
 * marketing consent, and nothing about readers is ever included. Sending waits
 * until the email address is confirmed (the household has used a sign-in link),
 * so nobody can opt someone else into marketing.
 */
export async function queueHubSpot(db, { challenge, household, kind, status, orderId = '' }) {
  if (!household.marketing_consent && kind !== 'consent_withdrawn') return false;
  const consentLine = kind === 'consent_withdrawn'
    ? `Withdrawn ${toDate(household.marketing_withdrawn_at || new Date())}`
    : `Opted in ${toDate(household.marketing_consent_at || new Date())} via ${household.marketing_consent_source || 'EventOS'}`;
  const properties = kind === 'consent_withdrawn'
    ? { wrts_marketing_consent: consentLine }
    : {
        firstname: household.first_name,
        lastname: household.last_name,
        ...(household.zip ? { zip: household.zip } : {}),
        wrts_wisdom_challenge: challenge.name,
        wrts_challenge_status: status,
        wrts_4w_interest: 'Wisdom',
        wrts_membership_status: 'Registered',
        wrts_marketing_consent: consentLine,
      };
  const out = await db.query(
    `INSERT IGNORE INTO hubspot_outbox (id, organization_id, household_id, dedupe_key, kind, email, properties)
     VALUES (:id, :o, :h, :k, :kind, :e, :p)`,
    { id: newId('hso'), o: challenge.organization_id, h: household.id, k: `${kind}:${challenge.id}:${household.id}:${orderId}`.slice(0, 190), kind, e: household.email, p: JSON.stringify(properties) },
  );
  return out.affectedRows === 1;
}

/** Sends due HubSpot items. Holds items for unconfirmed email addresses. */
export async function processHubSpotOutbox(db, cfg, fetchImpl = fetch) {
  const due = await db.query(
    `SELECT q.*, h.email_verified_at, h.marketing_consent FROM hubspot_outbox q JOIN households h ON h.id = q.household_id
      WHERE q.status = 'queued' AND q.next_attempt_at <= UTC_TIMESTAMP() AND h.email_verified_at IS NOT NULL
      ORDER BY q.created_at LIMIT 200`,
  );
  const byOrg = new Map();
  for (const item of due) {
    // Consent withdrawn after queueing: only the withdrawal itself still goes.
    if (!item.marketing_consent && item.kind !== 'consent_withdrawn') {
      await db.query("UPDATE hubspot_outbox SET status = 'canceled', last_error = 'Marketing consent withdrawn' WHERE id = :id", { id: item.id });
      continue;
    }
    if (!byOrg.has(item.organization_id)) byOrg.set(item.organization_id, []);
    byOrg.get(item.organization_id).push(item);
  }
  let sent = 0;
  for (const [orgId, items] of byOrg) {
    const ids = inList('i', items.map((i) => i.id));
    try {
      const integ = await getIntegration(db, cfg, orgId, 'hubspot');
      if (!integ?.accessToken) throw Object.assign(new Error('HubSpot is not connected for the organization running this challenge.'), { notConnected: true });
      if (!integ.settings.challengePropertiesReady) {
        await ensureHubSpotProperties(integ.accessToken, fetchImpl, HUBSPOT_CHALLENGE_PROPERTIES);
        await db.query("UPDATE integrations SET settings = JSON_SET(COALESCE(settings,'{}'), '$.challengePropertiesReady', true) WHERE organization_id = :o AND provider = 'hubspot'", { o: orgId });
      }
      // One upsert per email (by email: HubSpot never gets a duplicate contact). Later items win.
      const merged = new Map();
      for (const i of items) merged.set(i.email, { email: i.email, properties: { ...(merged.get(i.email)?.properties ?? {}), ...JSON.parse(i.properties) } });
      await upsertHubSpotContacts(integ.accessToken, [...merged.values()], fetchImpl);
      await db.query(`UPDATE hubspot_outbox SET status = 'sent', sent_at = UTC_TIMESTAMP(), attempts = attempts + 1, last_error = NULL WHERE id IN (${ids.sql})`, ids.params);
      const hh = inList('h', [...new Set(items.map((i) => i.household_id))]);
      await db.query(`UPDATE households SET hubspot_synced_at = UTC_TIMESTAMP() WHERE id IN (${hh.sql})`, hh.params);
      sent += items.length;
    } catch (e) {
      // Not connected: wait an hour without using up attempts. Errors: back off, give up after 8 tries.
      const wait = e.notConnected ? 60 : 'POW(2, LEAST(attempts, 8))';
      await db.query(
        `UPDATE hubspot_outbox SET attempts = attempts + :a, last_error = :err,
                status = IF(attempts >= 8, 'failed', 'queued'),
                next_attempt_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${wait} MINUTE) WHERE id IN (${ids.sql})`,
        { ...ids.params, a: e.notConnected ? 0 : 1, err: str(e.message, 500) },
      );
      if (!e.notConnected) log.error('hubspot challenge sync failed', { orgId, error: e.message });
    }
  }
  return sent;
}

// ---------- Orders ----------

/** Cancels unpaid orders whose checkout ran out, and returns their code seats. */
export async function releaseOrder(db, orderId, status = 'failed') {
  return db.tx(async (t) => {
    const o = await t.one("SELECT * FROM challenge_orders WHERE id = :id AND status = 'pending' FOR UPDATE", { id: orderId });
    if (!o) return false;
    await t.query('UPDATE challenge_orders SET status = :s WHERE id = :id', { s: status, id: o.id });
    await t.query("UPDATE challenge_participants SET status = 'canceled' WHERE order_id = :id AND status = 'pending'", { id: o.id });
    if (o.code_id && o.seats_reserved) await t.query('UPDATE challenge_codes SET uses = GREATEST(0, uses - :n) WHERE id = :c', { n: o.seats_reserved, c: o.code_id });
    return true;
  });
}

export async function sweepPendingOrders(db) {
  const stale = await db.query("SELECT id FROM challenge_orders WHERE status = 'pending' AND created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 3 HOUR) LIMIT 500");
  for (const o of stale) await releaseOrder(db, o.id, 'expired');
  return stale.length;
}

/**
 * Activates an order once it is free, sponsored or paid: readers become active,
 * organization seat purchases get their seat code, the household gets a
 * welcome email with a sign-in link, and consented adults are queued for HubSpot.
 */
export async function activateOrder(db, cfg, outbox, orderId, { status, stripeSessionId = null } = {}) {
  const done = await db.tx(async (t) => {
    const o = await t.one('SELECT * FROM challenge_orders WHERE id = :id FOR UPDATE', { id: orderId });
    if (!o || o.status !== 'pending') return null;
    await t.query('UPDATE challenge_orders SET status = :s, paid_at = IF(:s = \'paid\', UTC_TIMESTAMP(), paid_at), stripe_session_id = COALESCE(:ss, stripe_session_id) WHERE id = :id', { s: status, ss: stripeSessionId, id: o.id });
    await t.query("UPDATE challenge_participants SET status = 'active' WHERE order_id = :id AND status = 'pending'", { id: o.id });
    let seatCode = null;
    if (o.kind === 'seat_block') {
      const pkg = await t.one('SELECT * FROM challenge_packages WHERE id = :p', { p: o.package_id });
      seatCode = `ORG-${randomToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase()}`;
      await t.query(
        `INSERT INTO challenge_codes (id, challenge_id, code, kind, max_uses, funding, funder_name, funded_amount_cents, includes_medal, source_order_id)
         VALUES (:id, :c, :code, 'seat', :max, 'organization', :fn, :amt, :medal, :o)`,
        { id: newId('code'), c: o.challenge_id, code: seatCode, max: pkg.seats, fn: o.organization_name, amt: o.total_cents, medal: pkg.includes_medal, o: o.id },
      );
    }
    return { order: { ...o, status }, seatCode };
  });
  if (!done) return false;
  const { order, seatCode } = done;
  const challenge = await db.one('SELECT * FROM challenges WHERE id = :c', { c: order.challenge_id });
  const household = await db.one('SELECT * FROM households WHERE id = :h', { h: order.household_id });
  const readers = await db.query('SELECT display_name FROM challenge_participants WHERE order_id = :o', { o: order.id });
  const link = await signInLink(db, cfg, household, { hours: WELCOME_LINK_HOURS });
  const body = seatCode
    ? `Thank you for supporting ${challenge.name}, ${household.first_name}.\n\nYour organization seat code is ${seatCode}. It covers ${order.total_cents ? 'the seats you purchased' : 'your seats'}: share it with your readers' families and they enter it when they register at ${cfg.publicUrl}/c/${challenge.slug}.\n\nSee how many seats are used anytime in your dashboard:\n${link}\n\nThis link works for ${WELCOME_LINK_HOURS} hours. After that, request a new one from ${cfg.publicUrl}/my.`
    : `You're registered for ${challenge.name}, ${household.first_name}.\n\nReaders: ${readers.map((r) => r.display_name).join(', ')}\n\nOpen your reading dashboard to log reading and track progress:\n${link}\n\nThis link works for ${WELCOME_LINK_HOURS} hours. After that, request a new one from ${cfg.publicUrl}/my.`;
  await outbox.queue({ kind: 'challenge.welcome', to: household.email, subject: seatCode ? `Your seat code for ${challenge.name}` : `You're registered: ${challenge.name}`, body, dedupeKey: `challenge.welcome:${order.id}`, relatedEntity: 'challenge_order', relatedId: order.id });
  await queueHubSpot(db, { challenge, household, kind: 'registration', status: status === 'paid' ? 'Paid' : 'Registered', orderId: order.id });
  await audit(db, { orgId: challenge.organization_id, action: 'challenge.order_activated', entity: 'challenge_order', entityId: order.id, detail: { status, challengeId: challenge.id } });
  return true;
}

/** Stripe webhook hook for challenge orders (signature already verified). */
export function challengeCheckoutHandler(db, cfg, outbox) {
  return async ({ type, session, orgId }) => {
    const orderId = session.client_reference_id || session.metadata?.order_id;
    if (!orderId) return;
    const o = await db.one('SELECT o.id, c.organization_id FROM challenge_orders o JOIN challenges c ON c.id = o.challenge_id WHERE o.id = :id', { id: str(orderId, 40) });
    if (!o || o.organization_id !== orgId) return; // only the Stripe account that owns the challenge can settle its orders
    if ((type === 'checkout.session.completed' && session.payment_status === 'paid') || type === 'checkout.session.async_payment_succeeded') {
      await activateOrder(db, cfg, outbox, o.id, { status: 'paid', stripeSessionId: session.id });
    } else if (['checkout.session.expired', 'checkout.session.async_payment_failed'].includes(type)) {
      await releaseOrder(db, o.id, type === 'checkout.session.expired' ? 'expired' : 'failed');
    }
  };
}

// ---------- Progress, achievements, medals ----------

async function allocateMedal(t, challengeId) {
  const r = await t.query("UPDATE challenge_inventory SET quantity_allocated = quantity_allocated + 1 WHERE challenge_id = :c AND item_key = 'medal' AND quantity_allocated < quantity_total", { c: challengeId });
  return r.affectedRows === 1;
}

/** Gives medals to finishers who are waiting for stock, oldest first. */
export async function allocateWaiting(db, challengeId) {
  let n = 0;
  for (;;) {
    const got = await db.tx(async (t) => {
      const f = await t.one("SELECT id FROM challenge_fulfillment WHERE challenge_id = :c AND status = 'waiting_stock' ORDER BY created_at, id LIMIT 1 FOR UPDATE", { c: challengeId });
      if (!f) return false;
      if (!(await allocateMedal(t, challengeId))) return false;
      await t.query("UPDATE challenge_fulfillment SET status = 'allocated', allocated_at = UTC_TIMESTAMP() WHERE id = :id", { id: f.id });
      return true;
    });
    if (!got) return n;
    n++;
  }
}

/**
 * Recomputes a reader's progress from their activities under their rules
 * version: keeps achievements and completion in step, and creates or releases
 * the medal. A medal already shipped, delivered or picked up is never taken back.
 */
export async function refreshParticipant(db, participantId) {
  return db.tx(async (t) => {
    const p = await t.one('SELECT * FROM challenge_participants WHERE id = :id FOR UPDATE', { id: participantId });
    if (!p || !['active', 'completed'].includes(p.status)) return null;
    const rules = await rulesFor(t, p.challenge_id, p.rules_version);
    const acts = await t.query('SELECT metric, quantity, task_key AS taskKey, activity_date AS date FROM challenge_activities WHERE participant_id = :id AND voided_at IS NULL', { id: p.id });
    const progress = computeProgress(rules, acts);
    const have = (await t.query('SELECT achievement_key FROM challenge_achievements WHERE participant_id = :id', { id: p.id })).map((a) => a.achievement_key);
    const earned = progress.achievements.filter((k) => !have.includes(k));
    const lost = have.filter((k) => !progress.achievements.includes(k));
    for (const k of earned) await t.query('INSERT IGNORE INTO challenge_achievements (participant_id, achievement_key) VALUES (:p, :k)', { p: p.id, k });
    for (const k of lost) await t.query('DELETE FROM challenge_achievements WHERE participant_id = :p AND achievement_key = :k', { p: p.id, k });
    let completedNow = false;
    if (progress.complete && p.status === 'active') {
      completedNow = true;
      await t.query("UPDATE challenge_participants SET status = 'completed', completed_at = UTC_TIMESTAMP() WHERE id = :id", { id: p.id });
      if (p.medal_included) {
        const c = await t.one('SELECT settings FROM challenges WHERE id = :c', { c: p.challenge_id });
        const h = await t.one('SELECT ship_line1 FROM households WHERE id = :h', { h: p.household_id });
        const f = settingsOf(c).fulfillment;
        const method = f.ship && (h.ship_line1 || !f.pickup) ? 'ship' : 'pickup';
        const allocated = await allocateMedal(t, p.challenge_id);
        await t.query(
          `INSERT INTO challenge_fulfillment (id, challenge_id, participant_id, household_id, item_key, status, method, allocated_at)
           VALUES (:id, :c, :p, :h, 'medal', :s, :m, IF(:s = 'allocated', UTC_TIMESTAMP(), NULL))
           ON DUPLICATE KEY UPDATE id = id`,
          { id: newId('ful'), c: p.challenge_id, p: p.id, h: p.household_id, s: allocated ? 'allocated' : 'waiting_stock', m: method },
        );
      }
    } else if (!progress.complete && p.status === 'completed') {
      const f = await t.one('SELECT * FROM challenge_fulfillment WHERE participant_id = :p FOR UPDATE', { p: p.id });
      if (!f || !DONE_FULFILLMENT.includes(f.status)) {
        if (f?.status === 'allocated') await t.query("UPDATE challenge_inventory SET quantity_allocated = GREATEST(0, quantity_allocated - 1) WHERE challenge_id = :c AND item_key = 'medal'", { c: p.challenge_id });
        if (f) await t.query('DELETE FROM challenge_fulfillment WHERE id = :id', { id: f.id });
        await t.query("UPDATE challenge_participants SET status = 'active', completed_at = NULL WHERE id = :id", { id: p.id });
      }
    }
    return { progress, earned, lost, completedNow, participant: p };
  });
}

// ---------- Registration (shared by public and signed-in households) ----------

async function register(db, cfg, outbox, req, res, { fetchImpl, household: signedIn = null }) {
  const c = await db.one('SELECT * FROM challenges WHERE slug = :s', { s: str(req.params.slug, 120) });
  if (!c || !['published', 'closed'].includes(c.status)) return bad(res, 'Challenge not found.', 404);
  if (!registrationOpen(c)) return bad(res, 'Registration for this challenge is closed.', 409);
  const b = req.body ?? {};
  const pkg = await db.one('SELECT * FROM challenge_packages WHERE id = :p AND challenge_id = :c AND active = 1', { p: str(b.packageId, 40), c: c.id });
  if (!pkg) return bad(res, 'Choose a registration option.');
  const isSeatBlock = pkg.kind === 'organization';

  // Readers: first name or nickname and an age band. Nothing else.
  const readers = [];
  if (!isSeatBlock) {
    const list = Array.isArray(b.participants) ? b.participants : [];
    const max = pkg.kind === 'family' ? pkg.seats : 10;
    if (!list.length) return bad(res, 'Add at least one reader.');
    if (list.length > max) return bad(res, pkg.kind === 'family' ? `This package covers up to ${pkg.seats} readers.` : 'Register up to 10 readers at a time.');
    for (const p of list) {
      const n = validateDisplayName(p?.displayName);
      if (!n.ok) return bad(res, n.error);
      if (!AGE_BANDS[p?.ageBand]) return bad(res, `Choose an age group for ${n.value}.`);
      readers.push({ displayName: n.value, ageBand: p.ageBand });
    }
    if (new Set(readers.map((r) => r.displayName.toLowerCase())).size !== readers.length) return bad(res, 'Give each reader a different name or nickname.');
    if (readers.some((r) => r.ageBand !== 'adult') && b.guardianConsent !== true) return bad(res, 'A parent or guardian must give consent for readers under 18.');
  }
  const orgName = str(b.organizationName, 200);
  if (isSeatBlock && !orgName) return bad(res, 'Enter the organization’s name.');
  if (b.acceptTerms !== true) return bad(res, 'Accept the challenge terms to register.');

  // The adult who registers.
  let household = signedIn;
  if (!household) {
    const h = b.household ?? {};
    const email = str(h.email, 254).toLowerCase();
    const first = str(h.firstName, 100);
    const last = str(h.lastName, 100);
    if (!first || !last) return bad(res, 'Enter your first and last name.');
    if (!EMAIL_RE.test(email)) return bad(res, 'Enter a valid email address.');
    if (b.isAdult !== true) return bad(res, 'An adult (18 or older) must register. Parents and guardians register for their readers.');
    const existing = await db.one('SELECT * FROM households WHERE email = :e', { e: email });
    if (existing) {
      // Never let someone add readers to another person's account: the owner signs in first.
      if (existing.status === 'active') {
        const link = await signInLink(db, cfg, existing);
        await outbox.queue({ kind: 'challenge.login', to: existing.email, subject: 'Your WRTS reading dashboard link', body: `Someone (hopefully you) started a registration for ${c.name} with this email. You already have a reading account.\n\nSign in here to add readers (the link works for ${LOGIN_LINK_MINUTES} minutes):\n${link}\n\nIf this wasn't you, ignore this email.`, relatedEntity: 'household', relatedId: existing.id });
      }
      return bad(res, 'This email already has a WRTS reading account. We emailed you a sign-in link: sign in to add readers.', 409, { code: 'household_exists' });
    }
    const consent = b.marketingConsent === true;
    household = {
      id: newId('hh'), email, first_name: first, last_name: last,
      zip: str(h.zip, 12).replace(/[^0-9A-Za-z -]/g, '') || null,
      marketing_consent: consent ? 1 : 0, marketing_consent_source: consent ? `${c.name} registration` : null,
    };
    const ship = b.shipping ?? {};
    await db.query(
      `INSERT INTO households (id, email, first_name, last_name, zip, ship_line1, ship_line2, ship_city, ship_state, ship_postal,
         marketing_consent, marketing_consent_at, marketing_consent_source, terms_version, terms_accepted_at, created_ip)
       VALUES (:id, :e, :f, :l, :zip, :s1, :s2, :sc, :ss, :sp, :mc, IF(:mc = 1, UTC_TIMESTAMP(), NULL), :src, :tv, UTC_TIMESTAMP(), :ip)`,
      {
        id: household.id, e: email, f: first, l: last, zip: household.zip,
        s1: str(ship.line1, 200) || null, s2: str(ship.line2, 200) || null, sc: str(ship.city, 100) || null, ss: str(ship.state, 40) || null, sp: str(ship.postal, 12) || null,
        mc: household.marketing_consent, src: household.marketing_consent_source, tv: HOUSEHOLD_TERMS_VERSION, ip: str(req.ip, 64),
      },
    );
    household = await db.one('SELECT * FROM households WHERE id = :id', { id: household.id });
    await audit(db, { orgId: c.organization_id, action: 'household.created', entity: 'household', entityId: household.id, detail: { challengeId: c.id, marketingConsent: Boolean(household.marketing_consent) }, ip: req.ip });
  } else {
    // A signed-in household can opt in to marketing here; it never opts out by leaving the box empty.
    if (b.marketingConsent === true && !household.marketing_consent) {
      await db.query('UPDATE households SET marketing_consent = 1, marketing_consent_at = UTC_TIMESTAMP(), marketing_consent_source = :s, marketing_withdrawn_at = NULL WHERE id = :id', { s: `${c.name} registration`, id: household.id });
      household = await db.one('SELECT * FROM households WHERE id = :id', { id: household.id });
    }
    const dup = readers.length && await db.query(
      `SELECT display_name FROM challenge_participants WHERE challenge_id = :c AND household_id = :h
          AND (status IN ('active','completed') OR (status = 'pending' AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 3 HOUR)))`,
      { c: c.id, h: household.id },
    );
    const taken = new Set((dup || []).map((d) => d.display_name.toLowerCase()));
    const clash = readers.find((r) => taken.has(r.displayName.toLowerCase()));
    if (clash) return bad(res, `${clash.displayName} is already registered for this challenge.`, 409);
  }

  // Code: reserve seats or a use atomically so a code is never oversubscribed.
  let code = null;
  if (b.code) {
    code = await findCode(db, c.id, b.code);
    if (!code) return bad(res, 'That code isn’t valid for this challenge.');
    const why = codeApplies(code, pkg);
    if (why) return bad(res, why);
  }
  const price = priceOrder({ kind: pkg.kind, priceCents: pkg.price_cents }, { participants: Math.max(1, readers.length), code: codeForPricing(code) });
  const seatsNeeded = code ? (code.kind === 'seat' ? readers.length : 1) : 0;
  const orderId = newId('ord');
  const rulesVersion = c.rules_version;
  const medal = code?.kind === 'seat' && code.includes_medal != null ? Boolean(code.includes_medal) : Boolean(pkg.includes_medal);
  try {
    await db.tx(async (t) => {
      if (code) {
        const r = await t.query('UPDATE challenge_codes SET uses = uses + :n WHERE id = :id AND (max_uses IS NULL OR uses + :n <= max_uses)', { n: seatsNeeded, id: code.id });
        if (!r.affectedRows) throw Object.assign(new Error(code.kind === 'seat' ? 'This code doesn’t have enough seats left.' : 'This code has been used up.'), { status: 409 });
      }
      await t.query(
        `INSERT INTO challenge_orders (id, challenge_id, household_id, package_id, code_id, kind, participant_count, seats_reserved,
           subtotal_cents, discount_cents, total_cents, funding, status, organization_name, created_ip)
         VALUES (:id, :c, :h, :p, :code, :kind, :n, :seats, :sub, :disc, :tot, :fund, 'pending', :org, :ip)`,
        {
          id: orderId, c: c.id, h: household.id, p: pkg.id, code: code?.id ?? null, kind: isSeatBlock ? 'seat_block' : 'registration', n: readers.length, seats: seatsNeeded,
          sub: price.subtotalCents, disc: price.discountCents, tot: price.totalCents, fund: price.funding, org: isSeatBlock ? orgName : null, ip: str(req.ip, 64),
        },
      );
      for (const r of readers) {
        await t.query(
          `INSERT INTO challenge_participants (id, challenge_id, household_id, order_id, display_name, age_band, guardian_consent_at, guardian_consent_version, rules_version, medal_included, status)
           VALUES (:id, :c, :h, :o, :n, :a, IF(:minor = 1, UTC_TIMESTAMP(), NULL), :cv, :rv, :m, 'pending')`,
          { id: newId('rdr'), c: c.id, h: household.id, o: orderId, n: r.displayName, a: r.ageBand, minor: r.ageBand !== 'adult' ? 1 : 0, cv: r.ageBand !== 'adult' ? GUARDIAN_CONSENT_VERSION : null, rv: rulesVersion, m: medal ? 1 : 0 },
        );
      }
    });
  } catch (e) {
    if (e.status === 409) return bad(res, e.message, 409);
    throw e;
  }
  await audit(db, { orgId: c.organization_id, action: 'challenge.order_created', entity: 'challenge_order', entityId: orderId, detail: { challengeId: c.id, packageId: pkg.id, readers: readers.length, totalCents: price.totalCents, funding: price.funding, code: code?.code ?? null }, ip: req.ip });

  if (price.totalCents === 0) {
    await activateOrder(db, cfg, outbox, orderId, { status: price.funding === 'sponsor' || price.funding === 'organization' ? 'sponsored' : 'free' });
    return res.status(201).json({ ok: true, status: 'registered', orderId, email: household.email });
  }
  const stripe = await getIntegration(db, cfg, c.organization_id, 'stripe');
  if (!stripe?.secret) {
    await releaseOrder(db, orderId, 'failed');
    return bad(res, 'Online payment isn’t set up for this challenge yet. Contact We Run These Streetz.', 503);
  }
  const back = signedIn ? `${cfg.publicUrl}/my` : `${cfg.publicUrl}/c/${c.slug}`;
  let session;
  try {
    session = await createChallengeCheckout(stripe.secret, {
      orderId,
      email: household.email,
      title: `${c.name}: ${pkg.name}`,
      description: isSeatBlock ? `${pkg.seats} reader seats for ${orgName}` : `${readers.length} reader${readers.length === 1 ? '' : 's'}${price.discountCents ? `, ${money(price.discountCents)} off with code` : ''}`,
      amountCents: price.totalCents,
      successUrl: `${back}?registered=1`,
      cancelUrl: `${back}?canceled=1`,
    }, fetchImpl ? { fetchImpl } : undefined);
  } catch (e) {
    await releaseOrder(db, orderId, 'failed');
    throw e;
  }
  await db.query('UPDATE challenge_orders SET stripe_session_id = :s WHERE id = :id', { s: session.id, id: orderId });
  res.status(201).json({ ok: true, status: 'payment_required', checkoutUrl: session.url, orderId });
}

function quote(db) {
  return async (req, res) => {
    const c = await db.one('SELECT * FROM challenges WHERE slug = :s AND status IN (\'published\', \'closed\')', { s: str(req.params.slug, 120) });
    if (!c) return bad(res, 'Challenge not found.', 404);
    const pkg = await db.one('SELECT * FROM challenge_packages WHERE id = :p AND challenge_id = :c AND active = 1', { p: str(req.body?.packageId, 40), c: c.id });
    if (!pkg) return bad(res, 'Choose a registration option.');
    const readers = Math.max(1, Math.min(pkg.kind === 'family' ? pkg.seats : 10, Number(req.body?.participants) || 1));
    let code = null;
    if (req.body?.code) {
      code = await findCode(db, c.id, req.body.code);
      if (!code) return bad(res, 'That code isn’t valid for this challenge.');
      const why = codeApplies(code, pkg);
      if (why) return bad(res, why);
      const need = code.kind === 'seat' ? readers : 1;
      if (code.max_uses != null && code.uses + need > code.max_uses) return bad(res, code.kind === 'seat' ? 'This code doesn’t have enough seats left.' : 'This code has been used up.', 409);
    }
    const price = priceOrder({ kind: pkg.kind, priceCents: pkg.price_cents }, { participants: readers, code: codeForPricing(code) });
    res.json({ ...price, codeApplied: Boolean(code), codeLabel: code ? (code.kind === 'seat' ? `Seat covered by ${code.funder_name || 'a sponsor'}` : code.kind === 'percent' ? `${code.percent_off}% off` : `${money(code.amount_off_cents)} off`) : null });
  };
}

// ---------- Public router ----------

export function challengePublicRouter(db, cfg, outbox, { fetchImpl } = {}) {
  const r = Router();
  const scale = cfg.rateLimitScale ?? 1;
  const limiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 20 * scale });
  const quoteLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 120 * scale });

  r.get('/:slug', wrap(async (req, res) => {
    const c = await db.one("SELECT * FROM challenges WHERE slug = :s AND status IN ('published', 'closed')", { s: str(req.params.slug, 120) });
    if (!c) return bad(res, 'Challenge not found.', 404);
    res.json({ challenge: await publicView(db, c) });
  }));
  r.post('/:slug/quote', quoteLimiter, wrap(quote(db)));
  r.post('/:slug/register', limiter, wrap((req, res) => register(db, cfg, outbox, req, res, { fetchImpl })));
  return r;
}

// ---------- Household router ----------

async function householdView(db, h) {
  const parts = await db.query("SELECT * FROM challenge_participants WHERE household_id = :h AND status IN ('active','completed') ORDER BY created_at", { h: h.id });
  const orders = await db.query(
    `SELECT o.*, p.name AS package_name, cd.code AS seat_code, cd.max_uses AS seat_max, cd.uses AS seat_uses
       FROM challenge_orders o JOIN challenge_packages p ON p.id = o.package_id
       LEFT JOIN challenge_codes cd ON cd.source_order_id = o.id
      WHERE o.household_id = :h AND o.status <> 'expired' ORDER BY o.created_at DESC`,
    { h: h.id },
  );
  const challengeIds = [...new Set([...parts.map((p) => p.challenge_id), ...orders.map((o) => o.challenge_id)])];
  const challenges = [];
  for (const cid of challengeIds) {
    const c = await db.one('SELECT * FROM challenges WHERE id = :c', { c: cid });
    if (!c || c.status === 'archived') continue;
    const view = await publicView(db, c);
    const readers = [];
    for (const p of parts.filter((x) => x.challenge_id === cid)) {
      const rules = await rulesFor(db, cid, p.rules_version);
      const acts = await db.query('SELECT id, metric, quantity, task_key AS taskKey, activity_date AS date, note, created_at AS createdAt FROM challenge_activities WHERE participant_id = :p AND voided_at IS NULL ORDER BY activity_date DESC, created_at DESC', { p: p.id });
      const progress = computeProgress(rules, acts);
      const earned = await db.query('SELECT achievement_key AS k, earned_at AS at FROM challenge_achievements WHERE participant_id = :p', { p: p.id });
      const at = Object.fromEntries(earned.map((e) => [e.k, iso(e.at)]));
      const f = await db.one('SELECT status, method, carrier, tracking, shipped_at FROM challenge_fulfillment WHERE participant_id = :p', { p: p.id });
      readers.push({
        id: p.id, displayName: p.display_name, ageBand: p.age_band, status: p.status, completedAt: iso(p.completed_at), rulesVersion: p.rules_version,
        rules: { metrics: rules.metrics, goals: rules.goals, logging: rules.logging, completion: rules.completion },
        progress,
        achievements: rules.achievements.map((a) => ({ key: a.key, label: a.label, description: a.description, earned: Boolean(at[a.key]), earnedAt: at[a.key] ?? null })),
        medal: p.medal_included ? (f ? { status: f.status, method: f.method, carrier: f.carrier, tracking: f.tracking } : { status: 'not_yet_earned' }) : null,
        activities: acts.slice(0, 100).map((a) => ({ ...a, quantity: Number(a.quantity), date: toDate(a.date), createdAt: iso(a.createdAt) })),
      });
    }
    challenges.push({ ...view, today: todayIn(c.timezone), loggingOpen: loggingOpen(c), readers });
  }
  return {
    household: {
      firstName: h.first_name, lastName: h.last_name, email: h.email, zip: h.zip || '',
      marketingConsent: Boolean(h.marketing_consent),
      shipping: { line1: h.ship_line1 || '', line2: h.ship_line2 || '', city: h.ship_city || '', state: h.ship_state || '', postal: h.ship_postal || '' },
    },
    challenges,
    orders: orders.map((o) => ({
      id: o.id, challengeId: o.challenge_id, package: o.package_name, kind: o.kind, readers: o.participant_count, status: o.status, totalCents: o.total_cents, discountCents: o.discount_cents, createdAt: iso(o.created_at),
      seatCode: o.seat_code ? { code: o.seat_code, seats: o.seat_max, used: o.seat_uses, organization: o.organization_name } : null,
    })),
  };
}

export function householdRouter(db, cfg, outbox, { fetchImpl } = {}) {
  const r = Router();
  const scale = cfg.rateLimitScale ?? 1;
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 * scale });
  const writeLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 120 * scale, key: (req) => req.household?.id || req.ip });
  r.use(householdSession(db));

  // Always the same answer, so the form doesn't reveal who has an account.
  r.post('/login', loginLimiter, wrap(async (req, res) => {
    const email = str(req.body?.email, 254).toLowerCase();
    const answer = { ok: true, message: 'If that email has a reading account, a sign-in link is on its way. It works for 30 minutes.' };
    if (!EMAIL_RE.test(email)) return bad(res, 'Enter a valid email address.');
    const h = await db.one("SELECT * FROM households WHERE email = :e AND status = 'active'", { e: email });
    if (!h) return res.json(answer);
    const recent = await db.one("SELECT COUNT(*) AS n FROM tokens WHERE kind = 'household_login' AND email = :e AND created_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR)", { e: email });
    if (Number(recent.n) >= 5) return res.json(answer);
    const link = await signInLink(db, cfg, h);
    await outbox.queue({ kind: 'challenge.login', to: h.email, subject: 'Your WRTS reading dashboard link', body: `Sign in to your reading dashboard (the link works for ${LOGIN_LINK_MINUTES} minutes and only once):\n${link}\n\nIf you didn't ask for this, ignore this email.`, relatedEntity: 'household', relatedId: h.id });
    res.json(answer);
  }));

  r.post('/session', loginLimiter, wrap(async (req, res) => {
    const tok = await db.one("SELECT * FROM tokens WHERE token_hash = :h AND kind = 'household_login' AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()", { h: sha256(str(req.body?.token, 200)) });
    if (!tok) return bad(res, 'This sign-in link has expired or was already used. Request a new one.', 400);
    const h = await db.one("SELECT * FROM households WHERE email = :e AND status = 'active'", { e: tok.email });
    if (!h) return bad(res, 'This sign-in link has expired or was already used. Request a new one.', 400);
    const used = await db.query('UPDATE tokens SET used_at = UTC_TIMESTAMP() WHERE token_hash = :h AND used_at IS NULL', { h: tok.token_hash });
    if (!used.affectedRows) return bad(res, 'This sign-in link has expired or was already used. Request a new one.', 400);
    const token = randomToken();
    await db.query('INSERT INTO household_sessions (token_hash, household_id, expires_at, ip, user_agent) VALUES (:t, :h, DATE_ADD(UTC_TIMESTAMP(), INTERVAL :d DAY), :ip, :ua)', { t: sha256(token), h: h.id, d: SESSION_DAYS, ip: str(req.ip, 64), ua: str(req.headers['user-agent'], 255) });
    // Using the link confirms the email address. HubSpot items held for it can now go.
    await db.query('UPDATE households SET last_login_at = UTC_TIMESTAMP(), email_verified_at = COALESCE(email_verified_at, UTC_TIMESTAMP()) WHERE id = :id', { id: h.id });
    await audit(db, { action: 'household.login', entity: 'household', entityId: h.id, ip: req.ip });
    res.setHeader('Set-Cookie', cookieHeader(token, cfg, SESSION_DAYS * 86400));
    res.json({ ok: true });
  }));

  r.post('/logout', wrap(async (req, res) => {
    if (req.householdToken) await db.query('DELETE FROM household_sessions WHERE token_hash = :t', { t: req.householdToken });
    res.setHeader('Set-Cookie', cookieHeader('', cfg, 0));
    res.json({ ok: true });
  }));

  r.get('/me', requireHousehold, wrap(async (req, res) => {
    res.json(await householdView(db, req.household));
  }));

  r.post('/challenges/:slug/register', requireHousehold, writeLimiter, wrap((req, res) => register(db, cfg, outbox, req, res, { fetchImpl, household: req.household })));
  r.post('/challenges/:slug/quote', requireHousehold, writeLimiter, wrap(quote(db)));

  r.post('/activities', requireHousehold, writeLimiter, wrap(async (req, res) => {
    const p = await db.one("SELECT * FROM challenge_participants WHERE id = :p AND household_id = :h AND status IN ('active','completed')", { p: str(req.body?.participantId, 40), h: req.household.id });
    if (!p) return bad(res, 'Reader not found.', 404);
    const c = await db.one('SELECT * FROM challenges WHERE id = :c', { c: p.challenge_id });
    if (!loggingOpen(c)) return bad(res, 'This challenge isn’t open for logging.', 409);
    const rules = await rulesFor(db, c.id, p.rules_version);
    const date = str(req.body?.date, 10);
    const metric = str(req.body?.metric, 40);
    const day = DATE_RE.test(date) ? await db.one('SELECT COALESCE(SUM(quantity), 0) AS q FROM challenge_activities WHERE participant_id = :p AND metric = :m AND activity_date = :d AND voided_at IS NULL', { p: p.id, m: metric, d: date }) : { q: 0 };
    const tasks = (await db.query('SELECT task_key FROM challenge_activities WHERE participant_id = :p AND metric = :m AND voided_at IS NULL AND task_key IS NOT NULL', { p: p.id, m: metric })).map((x) => x.task_key);
    const v = validateEntry(rules, { metric, quantity: req.body?.quantity, date, note: req.body?.note, taskKey: req.body?.taskKey }, { today: todayIn(c.timezone), startsOn: c.starts_on, endsOn: c.ends_on, sameDayTotal: Number(day.q), tasksDone: tasks });
    if (!v.ok) return bad(res, v.errors[0], 400, { errors: v.errors });
    const id = newId('act');
    await db.query(
      'INSERT INTO challenge_activities (id, challenge_id, participant_id, household_id, metric, quantity, task_key, activity_date, note) VALUES (:id, :c, :p, :h, :m, :q, :t, :d, :n)',
      { id, c: c.id, p: p.id, h: req.household.id, m: v.entry.metric, q: v.entry.quantity, t: v.entry.taskKey, d: v.entry.date, n: v.entry.note },
    );
    const out = await refreshParticipant(db, p.id);
    if (out?.completedNow) {
      await outbox.queue({ kind: 'challenge.completed', to: req.household.email, subject: `${p.display_name} finished ${c.name}!`, body: `Congratulations! ${p.display_name} completed ${c.name}.\n\n${p.medal_included ? `${settingsOf(c).medalLabel}: we'll email you when it's on its way. Track it in your dashboard: ${cfg.publicUrl}/my` : `See the finisher badge in your dashboard: ${cfg.publicUrl}/my`}`, dedupeKey: `challenge.completed:${p.id}`, relatedEntity: 'challenge_participant', relatedId: p.id });
      await queueHubSpot(db, { challenge: c, household: req.household, kind: 'completed', status: 'Completed' });
    }
    res.status(201).json({ ok: true, id, progress: out?.progress, earned: out?.earned ?? [], completedNow: Boolean(out?.completedNow) });
  }));

  // Households remove their own entries. Kept (voided) for the record, never deleted.
  r.delete('/activities/:id', requireHousehold, writeLimiter, wrap(async (req, res) => {
    const a = await db.one('SELECT a.*, c.status AS cstatus FROM challenge_activities a JOIN challenges c ON c.id = a.challenge_id WHERE a.id = :id AND a.household_id = :h AND a.voided_at IS NULL', { id: str(req.params.id, 40), h: req.household.id });
    if (!a) return bad(res, 'Entry not found.', 404);
    if (!loggingOpen({ status: a.cstatus })) return bad(res, 'This challenge isn’t open for changes.', 409);
    await db.query("UPDATE challenge_activities SET voided_at = UTC_TIMESTAMP(), voided_by = :h, void_reason = 'Removed by household' WHERE id = :id", { id: a.id, h: req.household.id });
    const out = await refreshParticipant(db, a.participant_id);
    res.json({ ok: true, progress: out?.progress });
  }));

  r.patch('/profile', requireHousehold, writeLimiter, wrap(async (req, res) => {
    const b = req.body ?? {};
    const h = req.household;
    if ('zip' in b) await db.query('UPDATE households SET zip = :z WHERE id = :id', { z: str(b.zip, 12).replace(/[^0-9A-Za-z -]/g, '') || null, id: h.id });
    if (b.shipping && typeof b.shipping === 'object') {
      const s = b.shipping;
      await db.query('UPDATE households SET ship_line1 = :a, ship_line2 = :b, ship_city = :c, ship_state = :d, ship_postal = :e WHERE id = :id', { a: str(s.line1, 200) || null, b: str(s.line2, 200) || null, c: str(s.city, 100) || null, d: str(s.state, 40) || null, e: str(s.postal, 12) || null, id: h.id });
      // Medals waiting to be picked up switch to shipping once there's an address (if the challenge ships).
      if (s.line1) {
        const waiting = await db.query("SELECT f.id, c.settings FROM challenge_fulfillment f JOIN challenges c ON c.id = f.challenge_id WHERE f.household_id = :h AND f.method = 'pickup' AND f.status IN ('waiting_stock','allocated')", { h: h.id });
        for (const w of waiting) if (settingsOf(w).fulfillment.ship) await db.query("UPDATE challenge_fulfillment SET method = 'ship' WHERE id = :id", { id: w.id });
      }
    }
    if ('marketingConsent' in b) {
      const want = b.marketingConsent === true;
      if (want && !h.marketing_consent) {
        await db.query("UPDATE households SET marketing_consent = 1, marketing_consent_at = UTC_TIMESTAMP(), marketing_consent_source = 'Reading dashboard', marketing_withdrawn_at = NULL WHERE id = :id", { id: h.id });
        await audit(db, { action: 'household.marketing_opt_in', entity: 'household', entityId: h.id, ip: req.ip });
      } else if (!want && h.marketing_consent) {
        await db.query('UPDATE households SET marketing_consent = 0, marketing_withdrawn_at = UTC_TIMESTAMP() WHERE id = :id', { id: h.id });
        await db.query("UPDATE hubspot_outbox SET status = 'canceled', last_error = 'Marketing consent withdrawn' WHERE household_id = :id AND status = 'queued'", { id: h.id });
        // If HubSpot already has this contact, tell it consent was withdrawn so marketing stops there too.
        if (h.hubspot_synced_at) {
          const fresh = await db.one('SELECT * FROM households WHERE id = :id', { id: h.id });
          const c = await db.one('SELECT ch.* FROM challenges ch JOIN challenge_orders o ON o.challenge_id = ch.id WHERE o.household_id = :h ORDER BY o.created_at DESC LIMIT 1', { h: h.id });
          if (c) await queueHubSpot(db, { challenge: c, household: fresh, kind: 'consent_withdrawn', status: '', orderId: String(Date.now()) });
        }
        await audit(db, { action: 'household.marketing_withdrawn', entity: 'household', entityId: h.id, ip: req.ip });
      }
    }
    res.json({ ok: true });
  }));

  r.patch('/readers/:id', requireHousehold, writeLimiter, wrap(async (req, res) => {
    const n = validateDisplayName(req.body?.displayName);
    if (!n.ok) return bad(res, n.error);
    const out = await db.query("UPDATE challenge_participants SET display_name = :n WHERE id = :id AND household_id = :h AND status IN ('active','completed')", { n: n.value, id: str(req.params.id, 40), h: req.household.id });
    if (!out.affectedRows) return bad(res, 'Reader not found.', 404);
    res.json({ ok: true });
  }));

  // Everything EventOS holds about this household, as a download.
  r.get('/export', requireHousehold, wrap(async (req, res) => {
    const view = await householdView(db, req.household);
    await audit(db, { action: 'household.export', entity: 'household', entityId: req.household.id, ip: req.ip });
    res.setHeader('Content-Disposition', 'attachment; filename="wrts-reading-data.json"');
    res.json({ exportedAt: new Date().toISOString(), ...view });
  }));

  return r;
}

// ---------- Admin router ----------

function challengeAdminView(c) {
  return {
    id: c.id, organizationId: c.organization_id, slug: c.slug, name: c.name, pillar: c.pillar, tagline: c.tagline || '', description: c.description || '',
    status: c.status, timezone: c.timezone, registrationOpensAt: iso(c.registration_opens_at), registrationClosesAt: iso(c.registration_closes_at),
    startsOn: toDate(c.starts_on), endsOn: toDate(c.ends_on), rulesVersion: c.rules_version, settings: settingsOf(c), contactEmail: c.contact_email || '',
    version: c.version, createdAt: iso(c.created_at), updatedAt: iso(c.updated_at), registrationOpen: registrationOpen(c),
  };
}
function codeView(k) {
  return {
    id: k.id, code: k.code, kind: k.kind, percentOff: k.percent_off, amountOffCents: k.amount_off_cents, packageId: k.package_id, maxUses: k.max_uses, uses: k.uses,
    funding: k.funding, funderName: k.funder_name || '', fundedAmountCents: k.funded_amount_cents, includesMedal: k.includes_medal == null ? null : Boolean(k.includes_medal),
    sourceOrderId: k.source_order_id, startsAt: iso(k.starts_at), expiresAt: iso(k.expires_at), active: Boolean(k.active), createdAt: iso(k.created_at),
  };
}
function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const dateOrNull = (v) => (v == null || v === '' ? null : DATE_RE.test(String(v)) ? String(v) : undefined);
const dateTimeOrNull = (v) => {
  if (v == null || v === '') return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? undefined : d;
};

export function challengeAdminRouter(db, cfg, outbox) {
  const r = Router();
  r.use(platformGate);
  const masterOnly = (req, res, next) => (req.user.isMaster ? next() : bad(res, 'Only the master administrator can do this.', 403));
  const load = async (req, res) => {
    const c = await db.one('SELECT * FROM challenges WHERE id = :id', { id: str(req.params.id, 40) });
    if (!c) bad(res, 'Challenge not found.', 404);
    return c;
  };
  const record = (req, c, action, detail = null, entity = 'challenge', entityId = null) => audit(db, { orgId: c?.organization_id ?? null, userId: req.user.id, action, entity, entityId: entityId ?? c?.id, detail, ip: req.ip });

  r.get('/', wrap(async (req, res) => {
    const rows = await db.query(
      `SELECT c.*, o.name AS org_name,
              (SELECT COUNT(*) FROM challenge_participants p WHERE p.challenge_id = c.id AND p.status IN ('active','completed')) AS readers,
              (SELECT COUNT(*) FROM challenge_participants p WHERE p.challenge_id = c.id AND p.status = 'completed') AS completed
         FROM challenges c JOIN organizations o ON o.id = c.organization_id ORDER BY c.created_at DESC`,
    );
    res.json({ challenges: rows.map((c) => ({ ...challengeAdminView(c), organizationName: c.org_name, readers: Number(c.readers), completed: Number(c.completed) })), templates: Object.values(TEMPLATES).map((t) => ({ id: t.id, name: t.name, slug: t.slug, tagline: t.tagline })) });
  }));

  r.post('/', wrap(async (req, res) => {
    const b = req.body ?? {};
    const org = await db.one('SELECT id FROM organizations WHERE id = :o', { o: str(b.organizationId, 40) });
    if (!org) return bad(res, 'Choose the organization that runs this challenge (its Stripe and HubSpot accounts are used).');
    const tpl = b.template ? TEMPLATES[b.template] : null;
    if (b.template && !tpl) return bad(res, 'Unknown template.');
    const name = str(b.name, 200) || tpl?.name;
    if (!name) return bad(res, 'Enter a name.');
    const slug = str(b.slug, 120).toLowerCase() || tpl?.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120);
    if (!SLUG_RE.test(slug)) return bad(res, 'The web address can use lowercase letters, numbers and dashes.');
    if (await db.one('SELECT id FROM challenges WHERE slug = :s', { s: slug })) return bad(res, 'Another challenge already uses that web address.', 409);
    const rules = tpl ? tpl.rules : { metrics: [], goals: [], achievements: [] };
    const v = validateRules(rules);
    const id = newId('chl');
    await db.tx(async (t) => {
      await t.query(
        `INSERT INTO challenges (id, organization_id, slug, name, pillar, tagline, status, rules_version, settings, created_by, updated_by)
         VALUES (:id, :o, :s, :n, :p, :tag, 'draft', 1, :set, :u, :u)`,
        { id, o: org.id, s: slug, n: name, p: tpl?.pillar || (['wisdom', 'wellness', 'wealth', 'work'].includes(b.pillar) ? b.pillar : 'wisdom'), tag: tpl?.tagline || null, set: JSON.stringify({ fulfillment: { ship: true, pickup: false }, medalLabel: 'Finisher medal' }), u: req.user.id },
      );
      await t.query('INSERT INTO challenge_rule_versions (challenge_id, version, rules, note, created_by) VALUES (:c, 1, :r, :n, :u)', { c: id, r: JSON.stringify(v.rules), n: tpl ? `From template ${tpl.id}` : 'Blank', u: req.user.id });
      // Medal inventory starts at zero: administrators enter what's actually on hand.
      await t.query("INSERT INTO challenge_inventory (challenge_id, item_key, label) VALUES (:c, 'medal', 'Finisher medal')", { c: id });
    });
    const c = await db.one('SELECT * FROM challenges WHERE id = :id', { id });
    await record(req, c, 'challenge.create', { template: tpl?.id ?? null, slug });
    res.status(201).json({ challenge: challengeAdminView(c) });
  }));

  r.get('/:id', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const rules = await rulesFor(db, c.id, c.rules_version);
    const versions = await db.query('SELECT version, note, created_by AS createdBy, created_at AS createdAt FROM challenge_rule_versions WHERE challenge_id = :c ORDER BY version DESC', { c: c.id });
    const byVersion = await db.query("SELECT rules_version AS v, COUNT(*) AS n FROM challenge_participants WHERE challenge_id = :c AND status IN ('active','completed') GROUP BY rules_version", { c: c.id });
    const pkgs = await db.query('SELECT * FROM challenge_packages WHERE challenge_id = :c ORDER BY sort_order, price_cents', { c: c.id });
    const codes = await db.query('SELECT * FROM challenge_codes WHERE challenge_id = :c ORDER BY created_at DESC', { c: c.id });
    const inv = await db.query('SELECT * FROM challenge_inventory WHERE challenge_id = :c', { c: c.id });
    const invLog = await db.query('SELECT delta, quantity_total AS quantityTotal, reason, user_id AS userId, created_at AS createdAt FROM challenge_inventory_log WHERE challenge_id = :c ORDER BY id DESC LIMIT 50', { c: c.id });
    const stripe = await db.one("SELECT 1 AS ok FROM integrations WHERE organization_id = :o AND provider = 'stripe'", { o: c.organization_id });
    const hubspot = await db.one("SELECT 1 AS ok FROM integrations WHERE organization_id = :o AND provider = 'hubspot'", { o: c.organization_id });
    const org = await db.one('SELECT name FROM organizations WHERE id = :o', { o: c.organization_id });
    res.json({
      challenge: { ...challengeAdminView(c), organizationName: org?.name ?? '' },
      rules,
      ruleVersions: versions.map((x) => ({ ...x, createdAt: iso(x.createdAt), readers: Number(byVersion.find((b) => b.v === x.version)?.n ?? 0) })),
      packages: pkgs.map(packageView),
      codes: codes.map(codeView),
      inventory: inv.map((i) => ({ itemKey: i.item_key, label: i.label, quantityTotal: i.quantity_total, quantityAllocated: i.quantity_allocated, available: i.quantity_total - i.quantity_allocated, lowStockThreshold: i.low_stock_threshold, low: i.quantity_total - i.quantity_allocated <= i.low_stock_threshold })),
      inventoryLog: invLog.map((x) => ({ ...x, createdAt: iso(x.createdAt) })),
      integrations: { stripe: Boolean(stripe), hubspot: Boolean(hubspot) },
      webhookUrl: `${cfg.publicUrl}/api/webhooks/stripe/${c.organization_id}`,
      publicUrl: `${cfg.publicUrl}/c/${c.slug}`,
      units: UNITS,
    });
  }));

  r.patch('/:id', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const b = req.body ?? {};
    if (Number(b.version) !== c.version) return bad(res, 'Someone else changed this challenge. Reload to see their changes.', 409);
    const set = {};
    if ('name' in b) { set.name = str(b.name, 200); if (!set.name) return bad(res, 'Enter a name.'); }
    if ('slug' in b && b.slug !== c.slug) {
      if (c.status !== 'draft') return bad(res, 'The web address can only change while the challenge is a draft.', 409);
      const s = str(b.slug, 120).toLowerCase();
      if (!SLUG_RE.test(s)) return bad(res, 'The web address can use lowercase letters, numbers and dashes.');
      if (await db.one('SELECT id FROM challenges WHERE slug = :s AND id <> :id', { s, id: c.id })) return bad(res, 'Another challenge already uses that web address.', 409);
      set.slug = s;
    }
    if ('tagline' in b) set.tagline = str(b.tagline, 300) || null;
    if ('description' in b) set.description = str(b.description, 5000) || null;
    if ('contactEmail' in b) { const e = str(b.contactEmail, 254).toLowerCase(); if (e && !EMAIL_RE.test(e)) return bad(res, 'Enter a valid contact email.'); set.contact_email = e || null; }
    if ('timezone' in b) { if (!validTimeZone(b.timezone)) return bad(res, 'Choose a valid time zone.'); set.timezone = str(b.timezone, 60); }
    for (const [k, col] of [['startsOn', 'starts_on'], ['endsOn', 'ends_on']]) if (k in b) { const d = dateOrNull(b[k]); if (d === undefined) return bad(res, 'Use dates like 2027-01-15.'); set[col] = d; }
    for (const [k, col] of [['registrationOpensAt', 'registration_opens_at'], ['registrationClosesAt', 'registration_closes_at']]) if (k in b) { const d = dateTimeOrNull(b[k]); if (d === undefined) return bad(res, 'Enter a valid date and time.'); set[col] = d; }
    const starts = 'starts_on' in set ? set.starts_on : toDate(c.starts_on);
    const ends = 'ends_on' in set ? set.ends_on : toDate(c.ends_on);
    if (starts && ends && ends < starts) return bad(res, 'The end date is before the start date.');
    if (b.settings && typeof b.settings === 'object') {
      const cur = parse(c.settings, {});
      const f = b.settings.fulfillment ?? cur.fulfillment ?? {};
      if (!f.ship && !f.pickup) return bad(res, 'Choose at least one way to get medals to finishers (shipping or pickup).');
      set.settings = JSON.stringify({ ...cur, fulfillment: { ship: Boolean(f.ship), pickup: Boolean(f.pickup) }, medalLabel: str(b.settings.medalLabel ?? cur.medalLabel, 80) || 'Finisher medal', pickupNote: str(b.settings.pickupNote ?? cur.pickupNote, 300) });
    }
    if (!Object.keys(set).length) return bad(res, 'Nothing to change.');
    const cols = Object.keys(set);
    const out = await db.query(`UPDATE challenges SET ${cols.map((k) => `${k} = :${k}`).join(', ')}, version = version + 1, updated_by = :u WHERE id = :id AND version = :v`, { ...set, u: req.user.id, id: c.id, v: c.version });
    if (!out.affectedRows) return bad(res, 'Someone else changed this challenge. Reload to see their changes.', 409);
    await record(req, c, 'challenge.update', { fields: cols });
    res.json({ challenge: challengeAdminView(await db.one('SELECT * FROM challenges WHERE id = :id', { id: c.id })) });
  }));

  // New rules become a new version. Existing readers keep theirs.
  r.put('/:id/rules', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    if (c.status === 'archived') return bad(res, 'Archived challenges can’t change.', 409);
    if (Number(req.body?.rulesVersion) !== c.rules_version) return bad(res, 'The rules changed since you opened them. Reload first.', 409);
    const v = validateRules(req.body?.rules);
    if (!v.ok) return bad(res, v.errors[0], 400, { errors: v.errors });
    const next = c.rules_version + 1;
    await db.tx(async (t) => {
      const lock = await t.query('UPDATE challenges SET rules_version = :n, version = version + 1, updated_by = :u WHERE id = :id AND rules_version = :cur', { n: next, u: req.user.id, id: c.id, cur: c.rules_version });
      if (!lock.affectedRows) throw Object.assign(new Error('The rules changed since you opened them. Reload first.'), { status: 409 });
      await t.query('INSERT INTO challenge_rule_versions (challenge_id, version, rules, note, created_by) VALUES (:c, :v, :r, :n, :u)', { c: c.id, v: next, r: JSON.stringify(v.rules), n: str(req.body?.note, 300) || null, u: req.user.id });
    });
    await record(req, c, 'challenge.rules_update', { from: c.rules_version, to: next, note: str(req.body?.note, 300) || null });
    res.json({ ok: true, rulesVersion: next, rules: v.rules });
  }));

  // Moves every active reader to the current rules and recomputes their progress.
  r.post('/:id/rules/apply', masterOnly, wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    if (req.body?.confirm !== true) return bad(res, 'Confirm to move every reader to the current rules.');
    const ps = await db.query("SELECT id FROM challenge_participants WHERE challenge_id = :c AND status IN ('active','completed') AND rules_version <> :v", { c: c.id, v: c.rules_version });
    let completed = 0;
    let uncompleted = 0;
    for (const p of ps) {
      const before = await db.one('SELECT status FROM challenge_participants WHERE id = :id', { id: p.id });
      await db.query('UPDATE challenge_participants SET rules_version = :v WHERE id = :id', { v: c.rules_version, id: p.id });
      const out = await refreshParticipant(db, p.id);
      if (out?.completedNow) completed++;
      else if (before.status === 'completed' && out?.progress && !out.progress.complete) uncompleted++;
    }
    await allocateWaiting(db, c.id);
    await record(req, c, 'challenge.rules_applied', { rulesVersion: c.rules_version, readers: ps.length, completed, uncompleted });
    res.json({ ok: true, moved: ps.length, completed, uncompleted });
  }));

  r.post('/:id/status', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const to = req.body?.status;
    if (!CHALLENGE_STATUSES.includes(to)) return bad(res, 'Unknown status.');
    if ((to === 'archived' || c.status === 'archived') && !req.user.isMaster) return bad(res, 'Only the master administrator can archive or restore a challenge.', 403);
    if (to === 'published') {
      const problems = [];
      const rules = await rulesFor(db, c.id, c.rules_version);
      if (!validateRules(rules).ok || !rules.goals.length) problems.push('Finish the rules (at least one measurement and one goal).');
      if (!c.starts_on || !c.ends_on) problems.push('Set the challenge start and end dates.');
      const pk = await db.one('SELECT COUNT(*) AS n, SUM(price_cents > 0) AS paid, SUM(includes_medal) AS medals FROM challenge_packages WHERE challenge_id = :c AND active = 1', { c: c.id });
      if (!Number(pk.n)) problems.push('Add at least one active registration option.');
      if (Number(pk.paid) && !(await db.one("SELECT 1 AS ok FROM integrations WHERE organization_id = :o AND provider = 'stripe'", { o: c.organization_id }))) problems.push('Connect Stripe for the organization running this challenge (paid options need it).');
      if (problems.length) return bad(res, problems[0], 409, { problems });
    }
    await db.query('UPDATE challenges SET status = :s, version = version + 1, updated_by = :u WHERE id = :id', { s: to, u: req.user.id, id: c.id });
    await record(req, c, 'challenge.status', { from: c.status, to });
    res.json({ challenge: challengeAdminView(await db.one('SELECT * FROM challenges WHERE id = :id', { id: c.id })) });
  }));

  // ----- Packages -----
  function packageInput(b, existing = null) {
    const kind = existing ? existing.kind : b.kind;
    if (!PACKAGE_KINDS.includes(kind)) return { error: 'Choose individual, family or organization.' };
    const name = str(b.name ?? existing?.name, 120);
    if (!name) return { error: 'Enter a name.' };
    const price = b.priceCents ?? existing?.price_cents;
    if (!Number.isInteger(price) || price < 0 || price > 10000000) return { error: 'Enter a price in cents (0 for free).' };
    const seats = kind === 'individual' ? 1 : (b.seats ?? existing?.seats);
    if (!Number.isInteger(seats) || seats < 1 || seats > (kind === 'family' ? 12 : 10000)) return { error: kind === 'family' ? 'Family packages cover 1 to 12 readers.' : 'Enter the number of seats.' };
    if (kind === 'organization' && price === 0) return { error: 'Organization packages are paid. For donated seats, create a sponsor seat code instead.' };
    return { kind, name, description: str(b.description ?? existing?.description, 500) || null, price_cents: price, seats, includes_medal: (b.includesMedal ?? Boolean(existing?.includes_medal)) ? 1 : 0, active: (b.active ?? (existing ? Boolean(existing.active) : true)) ? 1 : 0, sort_order: Number.isInteger(b.sortOrder) ? b.sortOrder : existing?.sort_order ?? 0 };
  }
  r.post('/:id/packages', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const p = packageInput(req.body ?? {});
    if (p.error) return bad(res, p.error);
    const id = newId('pkg');
    await db.query('INSERT INTO challenge_packages (id, challenge_id, kind, name, description, price_cents, seats, includes_medal, active, sort_order) VALUES (:id, :c, :kind, :name, :description, :price_cents, :seats, :includes_medal, :active, :sort_order)', { id, c: c.id, ...p });
    await record(req, c, 'challenge.package_create', { packageId: id, ...p });
    res.status(201).json({ package: packageView(await db.one('SELECT * FROM challenge_packages WHERE id = :id', { id })) });
  }));
  r.patch('/:id/packages/:pid', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const ex = await db.one('SELECT * FROM challenge_packages WHERE id = :p AND challenge_id = :c', { p: str(req.params.pid, 40), c: c.id });
    if (!ex) return bad(res, 'Option not found.', 404);
    const p = packageInput(req.body ?? {}, ex);
    if (p.error) return bad(res, p.error);
    const sold = await db.one("SELECT COUNT(*) AS n FROM challenge_orders WHERE package_id = :p AND status IN ('paid','free','sponsored','pending')", { p: ex.id });
    if (Number(sold.n) && (p.price_cents !== ex.price_cents || p.seats !== ex.seats)) return bad(res, 'People have registered with this option, so its price and seats can’t change. Turn it off and add a new one.', 409);
    await db.query('UPDATE challenge_packages SET name = :name, description = :description, price_cents = :price_cents, seats = :seats, includes_medal = :includes_medal, active = :active, sort_order = :sort_order WHERE id = :id', { ...p, id: ex.id });
    await record(req, c, 'challenge.package_update', { packageId: ex.id, ...p });
    res.json({ package: packageView(await db.one('SELECT * FROM challenge_packages WHERE id = :id', { id: ex.id })) });
  }));

  // ----- Codes -----
  r.post('/:id/codes', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const b = req.body ?? {};
    const code = str(b.code, 40).toUpperCase().replace(/\s+/g, '') || `WRTS-${randomToken().replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase()}`;
    if (!/^[A-Z0-9-]{3,40}$/.test(code)) return bad(res, 'Codes use letters, numbers and dashes (3 to 40).');
    if (!CODE_KINDS.includes(b.kind)) return bad(res, 'Choose a percent discount, an amount discount or seats.');
    const row = { kind: b.kind, percent_off: null, amount_off_cents: null, funding: 'none', funder_name: null, funded_amount_cents: null, includes_medal: null };
    if (b.kind === 'percent') { if (!Number.isInteger(b.percentOff) || b.percentOff < 1 || b.percentOff > 100) return bad(res, 'Enter a percent from 1 to 100.'); row.percent_off = b.percentOff; }
    if (b.kind === 'amount') { if (!Number.isInteger(b.amountOffCents) || b.amountOffCents < 1) return bad(res, 'Enter the discount in cents.'); row.amount_off_cents = b.amountOffCents; }
    if (b.kind === 'seat') {
      if (!['organization', 'sponsor'].includes(b.funding)) return bad(res, 'Say who funds these seats: an organization or a sponsor.');
      row.funding = b.funding;
      row.funder_name = str(b.funderName, 200);
      if (!row.funder_name) return bad(res, 'Enter the organization or sponsor name.');
      if (!Number.isInteger(b.maxUses) || b.maxUses < 1) return bad(res, 'Enter how many seats the code covers.');
      if (b.fundedAmountCents != null && (!Number.isInteger(b.fundedAmountCents) || b.fundedAmountCents < 0)) return bad(res, 'Enter the committed amount in cents.');
      row.funded_amount_cents = b.fundedAmountCents ?? null;
      if (b.includesMedal != null) row.includes_medal = b.includesMedal ? 1 : 0;
    }
    const maxUses = b.maxUses == null || b.maxUses === '' ? null : b.maxUses;
    if (maxUses != null && (!Number.isInteger(maxUses) || maxUses < 1)) return bad(res, 'Enter a usage limit or leave it empty.');
    let packageId = null;
    if (b.packageId) {
      const pk = await db.one('SELECT id FROM challenge_packages WHERE id = :p AND challenge_id = :c', { p: str(b.packageId, 40), c: c.id });
      if (!pk) return bad(res, 'Option not found.');
      packageId = pk.id;
    }
    const startsAt = dateTimeOrNull(b.startsAt);
    const expiresAt = dateTimeOrNull(b.expiresAt);
    if (startsAt === undefined || expiresAt === undefined) return bad(res, 'Enter valid dates.');
    if (await db.one('SELECT id FROM challenge_codes WHERE challenge_id = :c AND code = :k', { c: c.id, k: code })) return bad(res, 'That code already exists for this challenge.', 409);
    const id = newId('code');
    await db.query(
      `INSERT INTO challenge_codes (id, challenge_id, code, kind, percent_off, amount_off_cents, package_id, max_uses, funding, funder_name, funded_amount_cents, includes_medal, starts_at, expires_at, created_by)
       VALUES (:id, :c, :code, :kind, :percent_off, :amount_off_cents, :pkg, :max, :funding, :funder_name, :funded_amount_cents, :includes_medal, :sa, :ea, :u)`,
      { id, c: c.id, code, ...row, pkg: packageId, max: maxUses, sa: startsAt, ea: expiresAt, u: req.user.id },
    );
    await record(req, c, 'challenge.code_create', { codeId: id, code, kind: b.kind, funding: row.funding, maxUses });
    res.status(201).json({ code: codeView(await db.one('SELECT * FROM challenge_codes WHERE id = :id', { id })) });
  }));
  r.patch('/:id/codes/:cid', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const k = await db.one('SELECT * FROM challenge_codes WHERE id = :k AND challenge_id = :c', { k: str(req.params.cid, 40), c: c.id });
    if (!k) return bad(res, 'Code not found.', 404);
    const b = req.body ?? {};
    const set = {};
    if ('active' in b) set.active = b.active ? 1 : 0;
    if ('maxUses' in b) {
      if (b.maxUses != null && (!Number.isInteger(b.maxUses) || b.maxUses < k.uses)) return bad(res, `The limit can’t be below the ${k.uses} already used.`);
      set.max_uses = b.maxUses;
    }
    if ('expiresAt' in b) { const d = dateTimeOrNull(b.expiresAt); if (d === undefined) return bad(res, 'Enter a valid date.'); set.expires_at = d; }
    if ('fundedAmountCents' in b && k.kind === 'seat') { if (b.fundedAmountCents != null && (!Number.isInteger(b.fundedAmountCents) || b.fundedAmountCents < 0)) return bad(res, 'Enter the committed amount in cents.'); set.funded_amount_cents = b.fundedAmountCents; }
    if (!Object.keys(set).length) return bad(res, 'Nothing to change.');
    await db.query(`UPDATE challenge_codes SET ${Object.keys(set).map((x) => `${x} = :${x}`).join(', ')} WHERE id = :id`, { ...set, id: k.id });
    await record(req, c, 'challenge.code_update', { codeId: k.id, ...set });
    res.json({ code: codeView(await db.one('SELECT * FROM challenge_codes WHERE id = :id', { id: k.id })) });
  }));

  // ----- Medal inventory -----
  r.put('/:id/inventory', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const b = req.body ?? {};
    const total = b.quantityTotal;
    if (!Number.isInteger(total) || total < 0 || total > 1000000) return bad(res, 'Enter the number of medals on hand (a whole number).');
    const reason = str(b.reason, 300);
    if (!reason) return bad(res, 'Say why the count changed (for example, “Shipment received from vendor”).');
    const threshold = Number.isInteger(b.lowStockThreshold) && b.lowStockThreshold >= 0 ? b.lowStockThreshold : null;
    const result = await db.tx(async (t) => {
      const inv = await t.one("SELECT * FROM challenge_inventory WHERE challenge_id = :c AND item_key = 'medal' FOR UPDATE", { c: c.id });
      if (total < inv.quantity_allocated) throw Object.assign(new Error(`${inv.quantity_allocated} medals are already set aside for finishers. The total can’t be lower.`), { status: 409 });
      await t.query("UPDATE challenge_inventory SET quantity_total = :q, low_stock_threshold = COALESCE(:th, low_stock_threshold), label = COALESCE(:l, label) WHERE challenge_id = :c AND item_key = 'medal'", { q: total, th: threshold, l: str(b.label, 120) || null, c: c.id });
      await t.query("INSERT INTO challenge_inventory_log (challenge_id, item_key, delta, quantity_total, reason, user_id) VALUES (:c, 'medal', :d, :q, :r, :u)", { c: c.id, d: total - inv.quantity_total, q: total, r: reason, u: req.user.id });
      return { delta: total - inv.quantity_total };
    }).catch((e) => (e.status === 409 ? { error: e.message } : Promise.reject(e)));
    if (result.error) return bad(res, result.error, 409);
    const allocated = await allocateWaiting(db, c.id);
    await record(req, c, 'challenge.inventory_adjust', { quantityTotal: total, delta: result.delta, reason, allocatedToWaiting: allocated });
    res.json({ ok: true, allocatedToWaiting: allocated });
  }));

  // ----- Fulfillment (personal data: audit-logged) -----
  async function fulfillmentRows(c, status) {
    return db.query(
      `SELECT f.*, p.display_name, h.first_name, h.last_name, h.email, h.ship_line1, h.ship_line2, h.ship_city, h.ship_state, h.ship_postal
         FROM challenge_fulfillment f JOIN challenge_participants p ON p.id = f.participant_id JOIN households h ON h.id = f.household_id
        WHERE f.challenge_id = :c ${status ? 'AND f.status = :s' : ''} ORDER BY f.created_at`,
      { c: c.id, s: status },
    );
  }
  r.get('/:id/fulfillment', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const status = FULFILLMENT_STATUSES.includes(req.query.status) ? req.query.status : null;
    const rows = await fulfillmentRows(c, status);
    await record(req, c, 'challenge.fulfillment_view', { status, rows: rows.length });
    res.json({
      fulfillment: rows.map((f) => ({
        id: f.id, reader: f.display_name, status: f.status, method: f.method, carrier: f.carrier || '', tracking: f.tracking || '',
        recipient: `${f.first_name} ${f.last_name}`, email: f.email,
        address: f.ship_line1 ? [f.ship_line1, f.ship_line2, `${f.ship_city || ''}, ${f.ship_state || ''} ${f.ship_postal || ''}`.trim()].filter(Boolean).join('\n') : '',
        allocatedAt: iso(f.allocated_at), shippedAt: iso(f.shipped_at), deliveredAt: iso(f.delivered_at), createdAt: iso(f.created_at),
      })),
    });
  }));
  r.get('/:id/fulfillment.csv', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const rows = await fulfillmentRows(c, FULFILLMENT_STATUSES.includes(req.query.status) ? req.query.status : null);
    const esc = (v) => {
      const s = v == null ? '' : String(v instanceof Date ? v.toISOString() : v);
      const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; // block spreadsheet formula injection
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const head = ['Fulfillment ID', 'Reader', 'Recipient', 'Email', 'Address line 1', 'Address line 2', 'City', 'State', 'Postal code', 'Method', 'Status', 'Carrier', 'Tracking'];
    const lines = [head.join(','), ...rows.map((f) => [f.id, f.display_name, `${f.first_name} ${f.last_name}`, f.email, f.ship_line1, f.ship_line2, f.ship_city, f.ship_state, f.ship_postal, f.method, f.status, f.carrier, f.tracking].map(esc).join(','))];
    await record(req, c, 'challenge.fulfillment_export', { rows: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${c.slug}-medal-fulfillment.csv"`);
    res.send(lines.join('\n'));
  }));
  r.patch('/:id/fulfillment/:fid', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const to = req.body?.status;
    const allowed = { allocated: ['shipped', 'picked_up', 'canceled'], shipped: ['delivered', 'canceled'], waiting_stock: ['canceled'], delivered: [], picked_up: [], canceled: [] };
    const out = await db.tx(async (t) => {
      const f = await t.one('SELECT * FROM challenge_fulfillment WHERE id = :id AND challenge_id = :c FOR UPDATE', { id: str(req.params.fid, 40), c: c.id });
      if (!f) return { error: 'Not found.', status: 404 };
      const tracking = str(req.body?.tracking, 120) || null;
      const carrier = str(req.body?.carrier, 60) || null;
      if (to === f.status && (tracking || carrier)) {
        await t.query('UPDATE challenge_fulfillment SET tracking = COALESCE(:tr, tracking), carrier = COALESCE(:ca, carrier), updated_by = :u WHERE id = :id', { tr: tracking, ca: carrier, u: req.user.id, id: f.id });
        return { f };
      }
      if (!allowed[f.status]?.includes(to)) return { error: `A medal that is ${f.status.replace('_', ' ')} can’t move to ${String(to).replace('_', ' ')}.`, status: 409 };
      if (to === 'canceled' && f.status === 'allocated') await t.query("UPDATE challenge_inventory SET quantity_allocated = GREATEST(0, quantity_allocated - 1) WHERE challenge_id = :c AND item_key = 'medal'", { c: c.id });
      await t.query(
        `UPDATE challenge_fulfillment SET status = :s, tracking = COALESCE(:tr, tracking), carrier = COALESCE(:ca, carrier), updated_by = :u,
                shipped_at = IF(:s = 'shipped', UTC_TIMESTAMP(), shipped_at), delivered_at = IF(:s IN ('delivered','picked_up'), UTC_TIMESTAMP(), delivered_at)
          WHERE id = :id`,
        { s: to, tr: tracking, ca: carrier, u: req.user.id, id: f.id },
      );
      return { f };
    });
    if (out.error) return bad(res, out.error, out.status);
    if (to === 'shipped') {
      const info = await db.one('SELECT p.display_name, h.email, f.carrier, f.tracking FROM challenge_fulfillment f JOIN challenge_participants p ON p.id = f.participant_id JOIN households h ON h.id = f.household_id WHERE f.id = :id', { id: out.f.id });
      await outbox.queue({ kind: 'challenge.medal_shipped', to: info.email, subject: `${info.display_name}'s medal is on its way`, body: `${info.display_name}'s ${settingsOf(c).medalLabel.toLowerCase()} for ${c.name} has shipped.${info.tracking ? `\n\n${info.carrier ? info.carrier + ' ' : ''}tracking: ${info.tracking}` : ''}\n\nTrack it in your dashboard: ${cfg.publicUrl}/my`, dedupeKey: `challenge.medal_shipped:${out.f.id}`, relatedEntity: 'challenge_fulfillment', relatedId: out.f.id });
    }
    if (to === 'canceled') await allocateWaiting(db, c.id);
    await record(req, c, 'challenge.fulfillment_update', { from: out.f.status, to }, 'challenge_fulfillment', out.f.id);
    res.json({ ok: true });
  }));

  // ----- Readers (personal data: audit-logged) -----
  r.get('/:id/participants', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const q = str(req.query.q, 120).toLowerCase();
    const rows = await db.query(
      `SELECT p.id, p.display_name, p.age_band, p.status, p.rules_version, p.completed_at, p.medal_included, p.created_at, h.first_name, h.last_name, h.email,
              COALESCE((SELECT SUM(a.quantity) FROM challenge_activities a WHERE a.participant_id = p.id AND a.voided_at IS NULL), 0) AS total,
              (SELECT COUNT(*) FROM challenge_activities a WHERE a.participant_id = p.id AND a.voided_at IS NULL) AS entries
         FROM challenge_participants p JOIN households h ON h.id = p.household_id
        WHERE p.challenge_id = :c AND p.status IN ('active','completed')
          ${q ? 'AND (h.email LIKE :q OR LOWER(h.last_name) LIKE :q OR LOWER(p.display_name) LIKE :q)' : ''}
        ORDER BY p.created_at DESC LIMIT 200`,
      { c: c.id, q: `%${q}%` },
    );
    await record(req, c, 'challenge.participants_view', { search: Boolean(q), rows: rows.length });
    res.json({
      participants: rows.map((p) => ({
        id: p.id, reader: p.display_name, ageBand: p.age_band, status: p.status, rulesVersion: p.rules_version, completedAt: iso(p.completed_at),
        medalIncluded: Boolean(p.medal_included), guardian: `${p.first_name} ${p.last_name}`, email: p.email, total: Number(p.total), entries: Number(p.entries), createdAt: iso(p.created_at),
      })),
    });
  }));
  r.get('/:id/participants/:pid/activities', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const p = await db.one('SELECT * FROM challenge_participants WHERE id = :p AND challenge_id = :c', { p: str(req.params.pid, 40), c: c.id });
    if (!p) return bad(res, 'Reader not found.', 404);
    const acts = await db.query('SELECT id, metric, quantity, task_key AS taskKey, activity_date AS date, note, source, created_at AS createdAt, voided_at AS voidedAt, void_reason AS voidReason FROM challenge_activities WHERE participant_id = :p ORDER BY activity_date DESC, created_at DESC', { p: p.id });
    await record(req, c, 'challenge.activities_view', { participantId: p.id }, 'challenge_participant', p.id);
    res.json({ activities: acts.map((a) => ({ ...a, quantity: Number(a.quantity), date: toDate(a.date), createdAt: iso(a.createdAt), voidedAt: iso(a.voidedAt) })) });
  }));
  r.post('/:id/activities/:aid/void', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const reason = str(req.body?.reason, 300);
    if (!reason) return bad(res, 'Say why this entry is being removed.');
    const a = await db.one('SELECT * FROM challenge_activities WHERE id = :a AND challenge_id = :c AND voided_at IS NULL', { a: str(req.params.aid, 40), c: c.id });
    if (!a) return bad(res, 'Entry not found.', 404);
    await db.query('UPDATE challenge_activities SET voided_at = UTC_TIMESTAMP(), voided_by = :u, void_reason = :r WHERE id = :id', { u: req.user.id, r: reason, id: a.id });
    const out = await refreshParticipant(db, a.participant_id);
    await allocateWaiting(db, c.id);
    await record(req, c, 'challenge.activity_void', { participantId: a.participant_id, reason }, 'challenge_activity', a.id);
    res.json({ ok: true, progress: out?.progress });
  }));

  // ----- Reports (aggregates only: no names or contact details) -----
  r.get('/:id/report', wrap(async (req, res) => {
    const c = await load(req, res);
    if (!c) return;
    const rules = await rulesFor(db, c.id, c.rules_version);
    const PAID = "('paid','free','sponsored')";
    const revenue = await db.one(
      `SELECT COALESCE(SUM(CASE WHEN status = 'paid' THEN total_cents END), 0) AS collected,
              COALESCE(SUM(CASE WHEN status = 'paid' THEN discount_cents END), 0) AS discounts,
              COALESCE(SUM(CASE WHEN status = 'paid' AND kind = 'seat_block' THEN total_cents END), 0) AS orgSeatSales,
              SUM(status = 'paid') AS paidOrders, SUM(status = 'free') AS freeOrders, SUM(status = 'sponsored') AS sponsoredOrders,
              SUM(status = 'pending') AS pendingOrders, SUM(status IN ('failed','expired')) AS abandonedOrders
         FROM challenge_orders WHERE challenge_id = :c`,
      { c: c.id },
    );
    const byPackage = await db.query(
      `SELECT p.id, p.name, p.kind, COUNT(o.id) AS orders, COALESCE(SUM(CASE WHEN o.status = 'paid' THEN o.total_cents END), 0) AS collected, COALESCE(SUM(o.participant_count), 0) AS readers
         FROM challenge_packages p LEFT JOIN challenge_orders o ON o.package_id = p.id AND o.status IN ${PAID}
        WHERE p.challenge_id = :c GROUP BY p.id, p.name, p.kind ORDER BY p.sort_order`,
      { c: c.id },
    );
    const people = await db.one(
      `SELECT COUNT(*) AS readers, COUNT(DISTINCT household_id) AS households, SUM(status = 'completed') AS completed,
              SUM(age_band = 'under_13') AS under13, SUM(age_band = '13_17') AS teens, SUM(age_band = 'adult') AS adults
         FROM challenge_participants WHERE challenge_id = :c AND status IN ('active','completed')`,
      { c: c.id },
    );
    const completionByBand = await db.query("SELECT age_band AS band, COUNT(*) AS readers, SUM(status = 'completed') AS completed FROM challenge_participants WHERE challenge_id = :c AND status IN ('active','completed') GROUP BY age_band", { c: c.id });
    const activity = await db.query(
      `SELECT a.metric, COALESCE(SUM(a.quantity), 0) AS total, COUNT(*) AS entries, COUNT(DISTINCT a.participant_id) AS activeReaders
         FROM challenge_activities a JOIN challenge_participants p ON p.id = a.participant_id
        WHERE a.challenge_id = :c AND a.voided_at IS NULL AND p.status IN ('active','completed') GROUP BY a.metric`,
      { c: c.id },
    );
    const weekly = await db.query(
      `SELECT DATE_SUB(a.activity_date, INTERVAL WEEKDAY(a.activity_date) DAY) AS week, a.metric, SUM(a.quantity) AS total, COUNT(*) AS entries
         FROM challenge_activities a WHERE a.challenge_id = :c AND a.voided_at IS NULL GROUP BY week, a.metric ORDER BY week`,
      { c: c.id },
    );
    const orgs = await db.query(
      `SELECT k.id, k.code, k.funding, k.funder_name, k.max_uses, k.uses, k.funded_amount_cents, k.active,
              (SELECT COUNT(*) FROM challenge_participants p JOIN challenge_orders o ON o.id = p.order_id WHERE o.code_id = k.id AND p.status IN ('active','completed')) AS readers,
              (SELECT COUNT(*) FROM challenge_participants p JOIN challenge_orders o ON o.id = p.order_id WHERE o.code_id = k.id AND p.status = 'completed') AS completed
         FROM challenge_codes k WHERE k.challenge_id = :c AND k.kind = 'seat' ORDER BY k.funder_name`,
      { c: c.id },
    );
    const discounts = await db.query(
      `SELECT k.code, k.kind, k.uses, k.max_uses, COALESCE(SUM(CASE WHEN o.status IN ${PAID} THEN o.discount_cents END), 0) AS discount
         FROM challenge_codes k LEFT JOIN challenge_orders o ON o.code_id = k.id WHERE k.challenge_id = :c AND k.kind <> 'seat' GROUP BY k.id, k.code, k.kind, k.uses, k.max_uses`,
      { c: c.id },
    );
    const fulfillment = await db.query('SELECT status, method, COUNT(*) AS n FROM challenge_fulfillment WHERE challenge_id = :c GROUP BY status, method', { c: c.id });
    const inv = await db.one("SELECT quantity_total, quantity_allocated, low_stock_threshold FROM challenge_inventory WHERE challenge_id = :c AND item_key = 'medal'", { c: c.id });
    const finishersWithMedal = await db.one("SELECT COUNT(*) AS n FROM challenge_participants WHERE challenge_id = :c AND status IN ('active','completed') AND medal_included = 1", { c: c.id });
    const hubspot = await db.query("SELECT q.status, COUNT(*) AS n FROM hubspot_outbox q JOIN households h ON h.id = q.household_id WHERE q.organization_id = :o AND EXISTS (SELECT 1 FROM challenge_orders o WHERE o.household_id = h.id AND o.challenge_id = :c) GROUP BY q.status", { o: c.organization_id, c: c.id });
    const consent = await db.one(`SELECT COUNT(*) AS households, SUM(h.marketing_consent) AS consented FROM households h WHERE EXISTS (SELECT 1 FROM challenge_orders o WHERE o.household_id = h.id AND o.challenge_id = :c AND o.status IN ${PAID})`, { c: c.id });
    const n = (v) => Number(v ?? 0);
    const readers = n(people.readers);
    await record(req, c, 'challenge.report_view');
    res.json({
      generatedAt: new Date().toISOString(),
      rulesVersion: c.rules_version,
      metrics: rules.metrics.map((m) => ({ key: m.key, label: m.label, unit: m.unit })),
      revenue: {
        collectedCents: n(revenue.collected), discountsCents: n(revenue.discounts), organizationSeatSalesCents: n(revenue.orgSeatSales),
        paidOrders: n(revenue.paidOrders), freeOrders: n(revenue.freeOrders), sponsoredOrders: n(revenue.sponsoredOrders), pendingOrders: n(revenue.pendingOrders), abandonedOrders: n(revenue.abandonedOrders),
        // Sponsor commitments are invoiced outside EventOS: reported, never counted as collected.
        sponsorCommittedCents: orgs.filter((o) => o.funding === 'sponsor').reduce((s, o) => s + n(o.funded_amount_cents), 0),
        byPackage: byPackage.map((p) => ({ id: p.id, name: p.name, kind: p.kind, orders: n(p.orders), readers: n(p.readers), collectedCents: n(p.collected) })),
        discountCodes: discounts.map((d) => ({ code: d.code, kind: d.kind, uses: n(d.uses), maxUses: d.max_uses, discountCents: n(d.discount) })),
      },
      participation: {
        readers, households: n(people.households), ageBands: { under_13: n(people.under13), '13_17': n(people.teens), adult: n(people.adults) },
        activity: activity.map((a) => ({ metric: a.metric, total: n(a.total), entries: n(a.entries), activeReaders: n(a.activeReaders), averagePerActiveReader: n(a.activeReaders) ? Math.round((n(a.total) / n(a.activeReaders)) * 10) / 10 : 0 })),
        weekly: weekly.map((w) => ({ week: toDate(w.week), metric: w.metric, total: n(w.total), entries: n(w.entries) })),
        notStarted: readers - (activity.length ? Math.max(...activity.map((a) => n(a.activeReaders))) : 0),
      },
      completion: {
        completed: n(people.completed), rate: readers ? Math.round((n(people.completed) / readers) * 1000) / 10 : 0,
        byAgeBand: completionByBand.map((b) => ({ band: b.band, readers: n(b.readers), completed: n(b.completed) })),
      },
      organizations: orgs.map((o) => ({ code: o.code, funding: o.funding, name: o.funder_name, seats: o.max_uses, seatsUsed: n(o.uses), readers: n(o.readers), completed: n(o.completed), committedCents: o.funded_amount_cents, active: Boolean(o.active) })),
      fulfillment: {
        inventory: inv ? { total: inv.quantity_total, allocated: inv.quantity_allocated, available: inv.quantity_total - inv.quantity_allocated, lowStock: inv.quantity_total - inv.quantity_allocated <= inv.low_stock_threshold } : null,
        readersWithMedal: n(finishersWithMedal.n),
        byStatus: fulfillment.map((f) => ({ status: f.status, method: f.method, count: n(f.n) })),
      },
      marketing: {
        households: n(consent.households), consented: n(consent.consented),
        hubspot: Object.fromEntries(hubspot.map((h) => [h.status, n(h.n)])),
      },
    });
  }));

  return r;
}

// ---------- Background work ----------

export function startChallengeWorkers(db, cfg, { fetchImpl = fetch, everyMs = 60_000 } = {}) {
  const tick = async () => {
    try {
      await sweepPendingOrders(db);
      await db.query('DELETE FROM household_sessions WHERE expires_at < UTC_TIMESTAMP()');
      await processHubSpotOutbox(db, cfg, fetchImpl);
    } catch (e) {
      log.error('challenge worker failed', { error: e.message });
    }
  };
  const t = setInterval(tick, everyMs);
  t.unref?.();
  setTimeout(tick, 5000).unref?.();
  return () => clearInterval(t);
}
