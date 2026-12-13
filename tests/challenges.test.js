// WISDOM challenge API tests against a real MySQL/MariaDB database
// (same database as api.test.js; the test script runs files one at a time).
// Synthetic test data lives only in this isolated test database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createPool, makeDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { signForTest } from '../server/stripe.js';
import { encrypt } from '../server/security.js';
import { createOutbox, totpCode, totpCounter, newTotpSecret, encryptSecret } from '../server/governance.js';
import { processHubSpotOutbox, sweepPendingOrders } from '../server/challenges.js';

const dbCfg = process.env.TEST_DATABASE_URL
  ? { uri: process.env.TEST_DATABASE_URL }
  : { host: '127.0.0.1', port: 3306, database: 'eventos_test', user: 'eventos', password: 'devpass' };

const PASSWORD = 'correct horse battery';
const WEBHOOK_SECRET = 'whsec_test_only';
let pool, db, server, base, cfg, outbox;
let available = true;
let admin; // master administrator client
let challengeId;
let slug;
const pk = {}; // package ids by name
const calls = [];

async function fakeFetch(url, init = {}) {
  const u = String(url);
  calls.push({ url: u, body: init.body });
  const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.includes('api.stripe.com/v1/checkout/sessions')) return json({ id: `cs_test_${calls.length}`, url: `https://checkout.stripe.com/c/pay/cs_test_${calls.length}` });
  if (u.includes('api.hubapi.com/crm/v3/properties/contacts')) return json({}, 201);
  if (u.includes('api.hubapi.com/crm/v3/objects/contacts/batch/upsert')) return json({ status: 'COMPLETE' });
  return json({ error: 'unexpected' }, 404);
}

function client() {
  let cookies = {};
  const call = async (method, path, body, headers = {}) => {
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + path, {
      method,
      headers: { 'X-Requested-With': 'eventos', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) {
      const [kv] = set.split(';');
      const i = kv.indexOf('=');
      cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
  };
  return { get: (p) => call('GET', p), post: (p, b = {}, h) => call('POST', p, b, h), patch: (p, b) => call('PATCH', p, b), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p), raw: call };
}

async function linkFromEmail(to, re) {
  const [rows] = await pool.query('SELECT body FROM email_outbox WHERE to_email = ? ORDER BY created_at DESC, id DESC', [to]);
  for (const r of rows) {
    const m = r.body.match(re);
    if (m) return m[1];
  }
  return null;
}
const one = async (sql, p = []) => (await pool.query(sql, p))[0][0];
const all = async (sql, p = []) => (await pool.query(sql, p))[0];


async function staffClient(email, { master = false, platformAdmin = false, mfa = true } = {}) {
  const secret = newTotpSecret();
  const id = `usr_${email.split('@')[0].replace(/\W/g, '')}`;
  await pool.query(
    "INSERT INTO users (id, email, display_name, password_hash, is_platform_admin, is_master, status, mfa_secret, mfa_enabled_at) VALUES (?, ?, 'Test', ?, ?, ?, 'active', ?, ?)",
    [id, email, await bcrypt.hash(PASSWORD, 4), platformAdmin ? 1 : 0, master ? 1 : 0, mfa ? encryptSecret(cfg, secret) : null, mfa ? new Date() : null],
  );
  const c = client();
  const l = await c.post('/api/auth/login', { email, password: PASSWORD });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  if (mfa) {
    const v = await c.post('/api/auth/mfa/verify', { ticket: l.body.ticket, code: totpCode(secret, totpCounter()) });
    assert.equal(v.status, 200, JSON.stringify(v.body));
  }
  return c;
}

async function stripeWebhook(orgId, type, session) {
  const raw = JSON.stringify({ id: `evt_${Math.random().toString(36).slice(2)}`, type, data: { object: session } });
  return fetch(`${base}/api/webhooks/stripe/${orgId}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signForTest(raw, WEBHOOK_SECRET) }, body: raw });
}

/** Signs a household in with the newest link emailed to it. */
async function household(email) {
  const c = client();
  const token = await linkFromEmail(email, /#login=([A-Za-z0-9_-]+)/);
  assert.ok(token, `sign-in link emailed to ${email}`);
  const s = await c.post('/api/household/session', { token });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return { c, token };
}

const reg = (extra = {}) => ({
  packageId: pk.free,
  household: { firstName: 'Jordan', lastName: 'Parent', email: `parent${Math.random().toString(36).slice(2, 8)}@example.org`, zip: '30301' },
  isAdult: true,
  participants: [{ displayName: 'Maya', ageBand: 'under_13' }],
  guardianConsent: true,
  acceptTerms: true,
  marketingConsent: false,
  ...extra,
});

before(async () => {
  try {
    pool = createPool(dbCfg);
    await pool.query('SELECT 1');
  } catch (e) {
    if (process.env.REQUIRE_DB === '1') throw e;
    available = false;
    return;
  }
  const [tables] = await pool.query('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()');
  await pool.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const { t } of tables) await pool.query(`DROP TABLE IF EXISTS \`${t}\``);
  await pool.query('SET FOREIGN_KEY_CHECKS = 1');
  await migrate(pool, () => {});
  db = makeDb(pool);
  cfg = loadConfig({ publicUrl: 'http://localhost:3999', db: dbCfg, masterEmail: 'master@wrts.test', rateLimitScale: 100 });
  const mailer = { configured: true, sent: [], async send(m) { this.sent.push(m); } };
  outbox = createOutbox(db, mailer);
  const app = createApp({ db, cfg, mailer, outbox, fetchImpl: fakeFetch });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;

  await pool.query("INSERT INTO organizations (id, name, tier, settings) VALUES ('org_wrts', 'We Run These Streetz', 'enterprise', '{}'), ('org_other', 'Other Org', 'pro', '{}')");
  for (const [o, p, secrets] of [['org_wrts', 'stripe', { secretKey: 'sk_test_x', webhookSecret: WEBHOOK_SECRET }], ['org_wrts', 'hubspot', { accessToken: 'pat-test' }], ['org_other', 'stripe', { secretKey: 'sk_test_y', webhookSecret: WEBHOOK_SECRET }]]) {
    await pool.query('INSERT INTO integrations (organization_id, provider, secret_enc, settings) VALUES (?, ?, ?, ?)', [o, p, encrypt(cfg.appSecret, JSON.stringify(secrets)), '{}']);
  }
  admin = await staffClient('master@wrts.test', { master: true });
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (pool) await pool.end();
});

const t = (name, fn) => test(name, async (ctx) => {
  if (!available) return ctx.skip('no test database');
  await fn(ctx);
});

t('admin routes: hidden from everyone but administrators with two-step sign-in', async () => {
  assert.equal((await client().get('/api/platform/challenges')).status, 404);
  const staff = await staffClient('staff@wrts.test');
  assert.equal((await staff.get('/api/platform/challenges')).status, 404);
  const noMfa = await staffClient('admin-nomfa@wrts.test', { platformAdmin: true, mfa: false });
  const r = await noMfa.get('/api/platform/challenges');
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'mfa_enrollment_required');
});

t('create Reading Is a Flex 2027 from its template: a draft with no invented prices, dates or medals', async () => {
  const r = await admin.post('/api/platform/challenges', { template: 'reading-is-a-flex-2027', organizationId: 'org_wrts' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  challengeId = r.body.challenge.id;
  slug = r.body.challenge.slug;
  assert.equal(slug, 'reading-is-a-flex-2027');
  assert.equal(r.body.challenge.status, 'draft');
  const d = await admin.get(`/api/platform/challenges/${challengeId}`);
  assert.deepEqual(d.body.rules.goals.map((g) => [g.kind, g.target]), [['sum', 300], ['count', 10]]);
  assert.equal(d.body.packages.length, 0);
  assert.equal(d.body.inventory[0].quantityTotal, 0);
  assert.equal(d.body.challenge.startsOn, null);
  // Drafts aren't public.
  assert.equal((await client().get(`/api/public/challenges/${slug}`)).status, 404);
  assert.equal((await admin.post('/api/platform/challenges', { template: 'reading-is-a-flex-2027', organizationId: 'org_wrts' })).status, 409);
});

t('publishing needs dates and an option; settings and packages are configured without code changes', async () => {
  let p = await admin.post(`/api/platform/challenges/${challengeId}/status`, { status: 'published' });
  assert.equal(p.status, 409);
  assert.ok(p.body.problems.length >= 2);
  const d = (await admin.get(`/api/platform/challenges/${challengeId}`)).body;
  const start = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const u = await admin.patch(`/api/platform/challenges/${challengeId}`, { version: d.challenge.version, startsOn: start, endsOn: end, timezone: 'UTC', settings: { fulfillment: { ship: true, pickup: true } } });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal((await admin.patch(`/api/platform/challenges/${challengeId}`, { version: d.challenge.version, name: 'stale' })).status, 409);
  for (const [key, body] of [
    ['free', { kind: 'individual', name: 'Free reader', priceCents: 0, includesMedal: false }],
    ['paid', { kind: 'individual', name: 'Reader with medal', priceCents: 1500, includesMedal: true }],
    ['family', { kind: 'family', name: 'Family', priceCents: 4000, seats: 4, includesMedal: true }],
    ['org', { kind: 'organization', name: 'Classroom seats', priceCents: 30000, seats: 25, includesMedal: true }],
  ]) {
    const r = await admin.post(`/api/platform/challenges/${challengeId}/packages`, body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    pk[key] = r.body.package.id;
  }
  assert.equal((await admin.post(`/api/platform/challenges/${challengeId}/packages`, { kind: 'organization', name: 'Free org', priceCents: 0, seats: 5 })).status, 400);
  p = await admin.post(`/api/platform/challenges/${challengeId}/status`, { status: 'published' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const pub = await client().get(`/api/public/challenges/${slug}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.challenge.registrationOpen, true);
  assert.equal(pub.body.challenge.packages.length, 4);
  assert.equal(pub.body.challenge.goal, '300 minutes and 10 reading sessions');
});

t('youth safeguards at registration', async () => {
  const pub = client();
  const url = `/api/public/challenges/${slug}/register`;
  assert.match((await pub.post(url, reg({ guardianConsent: false }))).body.error, /guardian must give consent/);
  assert.match((await pub.post(url, reg({ participants: [{ displayName: 'maya@example.com', ageBand: 'under_13' }] }))).body.error, /contact details/);
  assert.match((await pub.post(url, reg({ participants: [{ displayName: 'Maya Lynn Johnson', ageBand: 'under_13' }] }))).body.error, /first name or nickname/);
  assert.match((await pub.post(url, reg({ participants: [{ displayName: 'Maya', ageBand: '7' }] }))).body.error, /age group/);
  assert.match((await pub.post(url, reg({ isAdult: false }))).body.error, /adult/);
  assert.match((await pub.post(url, reg({ acceptTerms: false }))).body.error, /terms/);
  assert.match((await pub.post(url, reg({ packageId: pk.family, participants: Array.from({ length: 5 }, (_, i) => ({ displayName: `Kid${'abcde'[i]}`, ageBand: 'under_13' })) }))).body.error, /up to 4 readers/);
});

let fam; // { email, c }
t('free registration: welcome email with a sign-in link; the link works once', async () => {
  const body = reg({ marketingConsent: true });
  const r = await client().post(`/api/public/challenges/${slug}/register`, body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.status, 'registered');
  const email = body.household.email;
  const { c, token } = await household(email);
  fam = { email, c };
  assert.equal((await client().post('/api/household/session', { token })).status, 400);
  const me = await c.get('/api/household/me');
  assert.equal(me.status, 200);
  const reader = me.body.challenges[0].readers[0];
  assert.equal(reader.displayName, 'Maya');
  assert.equal(reader.progress.complete, false);
  assert.equal(reader.medal, null); // the free option has no medal
  const row = await one('SELECT guardian_consent_at, guardian_consent_version, rules_version FROM challenge_participants WHERE id = ?', [reader.id]);
  assert.ok(row.guardian_consent_at);
  assert.equal(row.rules_version, 1);
  // Another registration with the same email can't attach readers to this account.
  const again = await client().post(`/api/public/challenges/${slug}/register`, reg({ household: body.household, participants: [{ displayName: 'Intruder', ageBand: 'adult' }] }));
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'household_exists');
  assert.equal((await all("SELECT id FROM challenge_participants WHERE display_name = 'Intruder'")).length, 0);
});

t('household sign-in request never reveals whether an account exists', async () => {
  const a = await client().post('/api/household/login', { email: fam.email });
  const b = await client().post('/api/household/login', { email: 'nobody-here@example.org' });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, b.body);
  assert.equal((await client().get('/api/household/me')).status, 401);
});

t('paid medal registration: Stripe checkout, signed webhook activates it, duplicates and other organizations are ignored', async () => {
  const s = await fam.c.post(`/api/household/challenges/${slug}/register`, { packageId: pk.paid, participants: [{ displayName: 'Leo', ageBand: '13_17' }], guardianConsent: true, acceptTerms: true });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.status, 'payment_required');
  assert.match(s.body.checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);
  const body = decodeURIComponent(calls.filter((x) => x.url.includes('checkout/sessions')).at(-1).body);
  assert.match(body, /metadata\[kind\]=challenge_order/);
  assert.match(body, /unit_amount\]=1500/);
  const orderId = s.body.orderId;
  assert.equal((await one('SELECT status FROM challenge_participants WHERE order_id = ?', [orderId])).status, 'pending');
  // A webhook from a different organization's Stripe account can't settle this order.
  await stripeWebhook('org_other', 'checkout.session.completed', { id: 'cs_x', client_reference_id: orderId, payment_status: 'paid', metadata: { kind: 'challenge_order', order_id: orderId } });
  assert.equal((await one('SELECT status FROM challenge_orders WHERE id = ?', [orderId])).status, 'pending');
  const w = await stripeWebhook('org_wrts', 'checkout.session.completed', { id: 'cs_y', client_reference_id: orderId, payment_status: 'paid', metadata: { kind: 'challenge_order', order_id: orderId } });
  assert.equal(w.status, 200);
  const o = await one('SELECT status, paid_at, total_cents FROM challenge_orders WHERE id = ?', [orderId]);
  assert.equal(o.status, 'paid');
  assert.ok(o.paid_at);
  assert.equal((await one('SELECT status FROM challenge_participants WHERE order_id = ?', [orderId])).status, 'active');
  // Same reader again is refused.
  const dup = await fam.c.post(`/api/household/challenges/${slug}/register`, { packageId: pk.free, participants: [{ displayName: 'leo', ageBand: '13_17' }], guardianConsent: true, acceptTerms: true });
  assert.equal(dup.status, 409);
});

t('reading log: limits enforced; completion after 300 minutes and 10 sessions; medal waits for stock then is allocated', async () => {
  const me = (await fam.c.get('/api/household/me')).body;
  const leo = me.challenges[0].readers.find((r) => r.displayName === 'Leo');
  const today = me.challenges[0].today;
  const log = (q, date = today) => fam.c.post('/api/household/activities', { participantId: leo.id, metric: 'reading_minutes', quantity: q, date, note: 'A book' });
  const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  assert.equal((await log(30, tomorrow)).status, 400);
  assert.equal((await log(3)).status, 400);
  assert.equal((await log(500)).status, 400);
  // Someone else's reader can't be logged for.
  const other = await client().post(`/api/public/challenges/${slug}/register`, reg());
  assert.equal(other.status, 201);
  const otherReader = await one('SELECT id FROM challenge_participants WHERE order_id = ?', [other.body.orderId]);
  assert.equal((await fam.c.post('/api/household/activities', { participantId: otherReader.id, metric: 'reading_minutes', quantity: 30, date: today })).status, 404);

  const days = Array.from({ length: 10 }, (_, i) => new Date(Date.parse(today) - i * 86400000).toISOString().slice(0, 10));
  let last;
  for (const d of days.slice(0, 9)) {
    last = await log(30, d);
    assert.equal(last.status, 201, JSON.stringify(last.body));
  }
  assert.equal(last.body.progress.complete, false);
  assert.equal(last.body.progress.goals[1].current, 9);
  last = await log(30, days[9]);
  assert.equal(last.body.completedNow, true);
  assert.ok(last.body.earned.includes('finisher'));
  const f = await one('SELECT * FROM challenge_fulfillment WHERE participant_id = ?', [leo.id]);
  assert.equal(f.status, 'waiting_stock');
  assert.equal(f.method, 'pickup'); // no shipping address yet, pickup allowed
  assert.ok(await linkFromEmail(fam.email, /(finished Reading Is a Flex)/) || (await one("SELECT id FROM email_outbox WHERE kind = 'challenge.completed' AND to_email = ?", [fam.email])));

  // Inventory: a reason is required; then the waiting finisher gets a medal.
  assert.equal((await admin.put(`/api/platform/challenges/${challengeId}/inventory`, { quantityTotal: 5 })).status, 400);
  const inv = await admin.put(`/api/platform/challenges/${challengeId}/inventory`, { quantityTotal: 5, lowStockThreshold: 1, reason: 'Shipment received' });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.equal(inv.body.allocatedToWaiting, 1);
  assert.equal((await one('SELECT status FROM challenge_fulfillment WHERE participant_id = ?', [leo.id])).status, 'allocated');
  assert.equal((await one("SELECT quantity_allocated FROM challenge_inventory WHERE challenge_id = ?", [challengeId])).quantity_allocated, 1);
  assert.equal((await admin.put(`/api/platform/challenges/${challengeId}/inventory`, { quantityTotal: 0, reason: 'x' })).status, 409);

  // Removing an entry un-completes the reader and returns the medal to stock.
  const entry = (await fam.c.get('/api/household/me')).body.challenges[0].readers.find((r) => r.id === leo.id).activities[0];
  const del = await fam.c.del(`/api/household/activities/${entry.id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.progress.complete, false);
  assert.equal(await one('SELECT id FROM challenge_fulfillment WHERE participant_id = ?', [leo.id]), undefined);
  assert.equal((await one("SELECT quantity_allocated FROM challenge_inventory WHERE challenge_id = ?", [challengeId])).quantity_allocated, 0);
  assert.ok((await one('SELECT voided_at FROM challenge_activities WHERE id = ?', [entry.id])).voided_at, 'kept, voided');
  // Log it again: complete, medal allocated straight away; adding an address switches to shipping.
  assert.equal((await log(30, days[0])).body.completedNow, true);
  assert.equal((await one('SELECT status FROM challenge_fulfillment WHERE participant_id = ?', [leo.id])).status, 'allocated');
  await fam.c.patch('/api/household/profile', { shipping: { line1: '1 Main St', city: 'Atlanta', state: 'GA', postal: '30301' } });
  assert.equal((await one('SELECT method FROM challenge_fulfillment WHERE participant_id = ?', [leo.id])).method, 'ship');
  const me2 = (await fam.c.get('/api/household/me')).body.challenges[0].readers.find((r) => r.id === leo.id);
  assert.equal(me2.medal.status, 'allocated');
  assert.ok(me2.achievements.find((a) => a.key === 'finisher').earned);
});

t('fulfillment: allowed status changes, shipping email, audited exports with formula injection blocked', async () => {
  const list = await admin.get(`/api/platform/challenges/${challengeId}/fulfillment`);
  assert.equal(list.status, 200);
  const f = list.body.fulfillment[0];
  assert.equal(f.reader, 'Leo');
  assert.equal((await admin.patch(`/api/platform/challenges/${challengeId}/fulfillment/${f.id}`, { status: 'delivered' })).status, 409);
  const s = await admin.patch(`/api/platform/challenges/${challengeId}/fulfillment/${f.id}`, { status: 'shipped', carrier: 'USPS', tracking: '=HYPERLINK("x")' });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.ok(await one("SELECT id FROM email_outbox WHERE kind = 'challenge.medal_shipped' AND to_email = ?", [fam.email]));
  const csv = await admin.get(`/api/platform/challenges/${challengeId}/fulfillment.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.body, /'=HYPERLINK/);
  assert.ok(await one("SELECT id FROM audit_log WHERE action = 'challenge.fulfillment_export'"));
  assert.ok(await one("SELECT id FROM audit_log WHERE action = 'challenge.fulfillment_view'"));
  // A shipped medal is never taken back, even if an entry is removed.
  const leo = (await fam.c.get('/api/household/me')).body.challenges[0].readers.find((r) => r.displayName === 'Leo');
  await fam.c.del(`/api/household/activities/${leo.activities[0].id}`);
  assert.equal((await one('SELECT status FROM challenge_participants WHERE id = ?', [leo.id])).status, 'completed');
});

t('codes: percent and amount discounts, sponsor seats can’t be oversubscribed', async () => {
  const base2 = `/api/platform/challenges/${challengeId}/codes`;
  assert.equal((await admin.post(base2, { code: 'FLEX25', kind: 'percent', percentOff: 25 })).status, 201);
  assert.equal((await admin.post(base2, { code: 'FLEX25', kind: 'percent', percentOff: 10 })).status, 409);
  assert.equal((await admin.post(base2, { code: 'SPONSOR', kind: 'seat', funding: 'sponsor', funderName: 'Test Sponsor', maxUses: 2, fundedAmountCents: 50000 })).status, 201);
  const q = await client().post(`/api/public/challenges/${slug}/quote`, { packageId: pk.family, participants: 3, code: 'flex25' });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  assert.equal(q.body.totalCents, 3000);
  assert.equal((await client().post(`/api/public/challenges/${slug}/quote`, { packageId: pk.family, code: 'NOPE' })).status, 400);
  const three = await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.family, code: 'SPONSOR', participants: [{ displayName: 'Ana', ageBand: 'under_13' }, { displayName: 'Ben', ageBand: 'under_13' }, { displayName: 'Cy', ageBand: 'under_13' }] }));
  assert.equal(three.status, 409);
  const two = await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.family, code: 'SPONSOR', participants: [{ displayName: 'Ana', ageBand: 'under_13' }, { displayName: 'Ben', ageBand: '13_17' }] }));
  assert.equal(two.status, 201, JSON.stringify(two.body));
  const o = await one('SELECT status, funding, total_cents FROM challenge_orders WHERE id = ?', [two.body.orderId]);
  assert.deepEqual([o.status, o.funding, o.total_cents], ['sponsored', 'sponsor', 0]);
  assert.equal((await one("SELECT uses FROM challenge_codes WHERE code = 'SPONSOR'")).uses, 2);
  assert.equal((await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.free, code: 'SPONSOR' }))).status, 409);
});

t('abandoned checkouts release their code seats', async () => {
  await admin.post(`/api/platform/challenges/${challengeId}/codes`, { code: 'HALF', kind: 'percent', percentOff: 50, maxUses: 1 });
  const r = await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.paid, code: 'HALF' }));
  assert.equal(r.body.status, 'payment_required');
  assert.equal((await one("SELECT uses FROM challenge_codes WHERE code = 'HALF'")).uses, 1);
  assert.equal((await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.paid, code: 'HALF' }))).status, 409);
  await stripeWebhook('org_wrts', 'checkout.session.expired', { id: 'cs_z', client_reference_id: r.body.orderId, metadata: { kind: 'challenge_order', order_id: r.body.orderId } });
  assert.equal((await one('SELECT status FROM challenge_orders WHERE id = ?', [r.body.orderId])).status, 'expired');
  assert.equal((await one("SELECT uses FROM challenge_codes WHERE code = 'HALF'")).uses, 0);
  // The sweeper does the same for checkouts Stripe never reports back on.
  const r2 = await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.paid, code: 'HALF' }));
  await pool.query('UPDATE challenge_orders SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 4 HOUR) WHERE id = ?', [r2.body.orderId]);
  assert.equal(await sweepPendingOrders(db), 1);
  assert.equal((await one("SELECT uses FROM challenge_codes WHERE code = 'HALF'")).uses, 0);
});

t('organization package: paid seat block creates a seat code the organization shares', async () => {
  const email = `teacher${Date.now()}@school.example`;
  const r = await client().post(`/api/public/challenges/${slug}/register`, { packageId: pk.org, organizationName: 'Test Elementary', household: { firstName: 'Terry', lastName: 'Teacher', email }, isAdult: true, acceptTerms: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  await stripeWebhook('org_wrts', 'checkout.session.completed', { id: 'cs_org', client_reference_id: r.body.orderId, payment_status: 'paid', metadata: { kind: 'challenge_order', order_id: r.body.orderId } });
  const code = await one('SELECT * FROM challenge_codes WHERE source_order_id = ?', [r.body.orderId]);
  assert.equal(code.kind, 'seat');
  assert.equal(code.max_uses, 25);
  assert.equal(code.funding, 'organization');
  assert.ok(await linkFromEmail(email, new RegExp(`(${code.code})`)));
  const { c } = await household(email);
  const me = await c.get('/api/household/me');
  assert.equal(me.body.orders[0].seatCode.code, code.code);
  const used = await client().post(`/api/public/challenges/${slug}/register`, reg({ packageId: pk.free, code: code.code }));
  assert.equal(used.status, 201);
  // The seat inherits the organization package's medal.
  assert.equal((await one('SELECT medal_included FROM challenge_participants WHERE order_id = ?', [used.body.orderId])).medal_included, 1);
});

t('HubSpot: adults with marketing consent only, held until the email is confirmed, never reader data, consent withdrawal honored', async () => {
  // A consenting registrant who hasn't used a sign-in link yet is held.
  const pending = reg({ marketingConsent: true, participants: [{ displayName: 'Zed', ageBand: 'under_13' }] });
  await client().post(`/api/public/challenges/${slug}/register`, pending);
  calls.length = 0;
  await processHubSpotOutbox(db, cfg, fakeFetch);
  const upserts = calls.filter((x) => x.url.includes('batch/upsert'));
  assert.equal(upserts.length, 1);
  const inputs = JSON.parse(upserts[0].body).inputs;
  assert.deepEqual(inputs.map((i) => i.id), [fam.email]); // confirmed, consenting household only
  assert.equal(inputs[0].idProperty, 'email');
  const sent = JSON.stringify(inputs);
  for (const name of ['Maya', 'Leo', 'Zed', 'under_13', '13_17']) assert.ok(!sent.includes(name), `HubSpot payload must not include ${name}`);
  assert.equal(inputs[0].properties.wrts_wisdom_challenge, 'Reading Is a Flex: The 2027 Literacy Challenge');
  assert.ok(calls.some((x) => x.url.includes('/properties/contacts')), 'custom properties created');
  // Non-consenting households are never queued.
  assert.equal((await one("SELECT COUNT(*) AS n FROM hubspot_outbox q JOIN households h ON h.id = q.household_id WHERE h.marketing_consent = 0 AND q.kind <> 'consent_withdrawn'")).n, 0);
  assert.equal((await one('SELECT q.status FROM hubspot_outbox q JOIN households h ON h.id = q.household_id WHERE h.email = ?', [pending.household.email])).status, 'queued');
  // Withdrawal: queued items are canceled and HubSpot is told.
  await fam.c.patch('/api/household/profile', { marketingConsent: false });
  const w = await one("SELECT * FROM hubspot_outbox WHERE kind = 'consent_withdrawn' AND email = ?", [fam.email]);
  assert.ok(w);
  assert.deepEqual(Object.keys(JSON.parse(w.properties)), ['wrts_marketing_consent']);
  calls.length = 0;
  await processHubSpotOutbox(db, cfg, fakeFetch);
  assert.match(JSON.parse(calls.find((x) => x.url.includes('batch/upsert')).body).inputs[0].properties.wrts_marketing_consent, /^Withdrawn/);
  // Registering again with the box unticked never opts a signed-in household back in or out.
  await fam.c.post(`/api/household/challenges/${slug}/register`, { packageId: pk.free, participants: [{ displayName: 'Nia', ageBand: 'adult' }], acceptTerms: true, marketingConsent: false });
  assert.equal((await one('SELECT marketing_consent FROM households WHERE email = ?', [fam.email])).marketing_consent, 0);
});

t('rule changes create a version; existing readers keep theirs until the master administrator applies it', async () => {
  const d = (await admin.get(`/api/platform/challenges/${challengeId}`)).body;
  const bad = await admin.put(`/api/platform/challenges/${challengeId}/rules`, { rulesVersion: d.challenge.rulesVersion, rules: { ...d.rules, goals: [] } });
  assert.equal(bad.status, 400);
  const rules = { ...d.rules, goals: d.rules.goals.map((g) => (g.key === 'minutes' ? { ...g, target: 360 } : g)) };
  const ok = await admin.put(`/api/platform/challenges/${challengeId}/rules`, { rulesVersion: d.challenge.rulesVersion, rules, note: 'Raise to 360 for testing' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.rulesVersion, 2);
  assert.equal((await admin.put(`/api/platform/challenges/${challengeId}/rules`, { rulesVersion: 1, rules })).status, 409);
  const maya = (await fam.c.get('/api/household/me')).body.challenges[0].readers.find((r) => r.displayName === 'Maya');
  assert.equal(maya.rulesVersion, 1);
  assert.equal(maya.progress.goals[0].target, 300);
  const fresh = await client().post(`/api/public/challenges/${slug}/register`, reg());
  assert.equal((await one('SELECT rules_version FROM challenge_participants WHERE order_id = ?', [fresh.body.orderId])).rules_version, 2);
  const platformAdmin = await staffClient('admin2@wrts.test', { platformAdmin: true });
  assert.equal((await platformAdmin.post(`/api/platform/challenges/${challengeId}/rules/apply`, { confirm: true })).status, 403);
  const applied = await admin.post(`/api/platform/challenges/${challengeId}/rules/apply`, { confirm: true });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.ok(applied.body.moved >= 1);
  assert.ok(await one("SELECT id FROM audit_log WHERE action = 'challenge.rules_applied'"));
});

t('admin void with a reason, audited; participant lists are audited', async () => {
  const list = await admin.get(`/api/platform/challenges/${challengeId}/participants?q=${encodeURIComponent(fam.email)}`);
  assert.equal(list.status, 200);
  assert.ok(list.body.participants.every((p) => p.email === fam.email));
  const maya = list.body.participants.find((p) => p.reader === 'Maya');
  assert.ok(await one("SELECT id FROM audit_log WHERE action = 'challenge.participants_view'"));
  const me = (await fam.c.get('/api/household/me')).body.challenges[0].readers.find((r) => r.displayName === 'Maya');
  const today = (await fam.c.get('/api/household/me')).body.challenges[0].today;
  const a = await fam.c.post('/api/household/activities', { participantId: me.id, metric: 'reading_minutes', quantity: 20, date: today });
  assert.equal((await admin.post(`/api/platform/challenges/${challengeId}/activities/${a.body.id}/void`, {})).status, 400);
  assert.equal((await admin.post(`/api/platform/challenges/${challengeId}/activities/${a.body.id}/void`, { reason: 'Duplicate entry' })).status, 200);
  const acts = await admin.get(`/api/platform/challenges/${challengeId}/participants/${maya.id}/activities`);
  assert.equal(acts.body.activities[0].voidReason, 'Duplicate entry');
});

t('reports: revenue, participation, completion, organizations and fulfillment as aggregates without personal data', async () => {
  const r = await admin.get(`/api/platform/challenges/${challengeId}/report`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.revenue.collectedCents, 1500 + 30000);
  assert.equal(r.body.revenue.sponsorCommittedCents, 50000);
  assert.equal(r.body.revenue.organizationSeatSalesCents, 30000);
  assert.ok(r.body.participation.readers >= 6);
  assert.ok(r.body.participation.activity[0].total > 0);
  assert.equal(r.body.completion.completed, 1);
  assert.ok(r.body.organizations.some((o) => o.name === 'Test Sponsor' && o.seatsUsed === 2 && o.readers === 2));
  assert.ok(r.body.organizations.some((o) => o.name === 'Test Elementary' && o.funding === 'organization'));
  assert.equal(r.body.fulfillment.inventory.total, 5);
  const text = JSON.stringify(r.body);
  for (const pii of [fam.email, 'Maya', 'Leo', 'Jordan']) assert.ok(!text.includes(pii), `report must not include ${pii}`);
});

t('no public reader data anywhere; households export their own data', async () => {
  const pub = JSON.stringify((await client().get(`/api/public/challenges/${slug}`)).body);
  for (const name of ['Maya', 'Leo', fam.email]) assert.ok(!pub.includes(name));
  const ex = await fam.c.get('/api/household/export');
  assert.equal(ex.status, 200);
  assert.equal(ex.body.household.email, fam.email);
  assert.match(ex.headers.get('content-disposition'), /attachment/);
  // Household cookies don't reach staff or admin routes.
  assert.equal((await fam.c.get('/api/platform/challenges')).status, 404);
  assert.equal((await fam.c.post('/api/household/logout')).status, 200);
  assert.equal((await fam.c.get('/api/household/me')).status, 401);
});

t('closing and archiving: closed stops registration; archiving is master-only', async () => {
  const platformAdmin = await staffClient('admin3@wrts.test', { platformAdmin: true });
  assert.equal((await platformAdmin.post(`/api/platform/challenges/${challengeId}/status`, { status: 'archived' })).status, 403);
  assert.equal((await admin.post(`/api/platform/challenges/${challengeId}/status`, { status: 'closed' })).status, 200);
  assert.equal((await client().post(`/api/public/challenges/${slug}/register`, reg())).status, 409);
  assert.equal((await client().get(`/api/public/challenges/${slug}`)).body.challenge.registrationOpen, false);
  assert.ok(await one("SELECT id FROM audit_log WHERE action = 'challenge.status'"));
});
