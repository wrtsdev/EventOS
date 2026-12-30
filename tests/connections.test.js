// Outside sources beyond RunSignup: Zeffy, Givebutter and MCP servers.
// Unit tests need no database; the API tests use the same test database as
// api.test.js (files run one at a time). Synthetic data only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { isPrivateAddress, assertSafeUrl, mapPerson, findRecords, mcpClient } from '../server/connectors.js';
import { canCallTool } from '../server/integrations.js';
import { EVENT_TYPES, isMovementType, getEventType } from '../src/domain/catalog.js';
import { createPool, makeDb, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { createOutbox } from '../server/governance.js';

// ---------- Unit ----------

test('private, loopback, link-local and metadata addresses are refused', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '151.101.1.1', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('MCP addresses: https and public only', async () => {
  const lookup = async (host) => (host === 'internal.example' ? [{ address: '10.1.2.3' }] : [{ address: '93.184.216.34' }]);
  await assert.rejects(assertSafeUrl('http://crm.example/mcp', { lookup }), /https/);
  await assert.rejects(assertSafeUrl('https://internal.example/mcp', { lookup }), /private network/);
  await assert.rejects(assertSafeUrl('https://169.254.169.254/latest', { lookup }), /private network/);
  await assert.rejects(assertSafeUrl('https://user:pw@crm.example/mcp', { lookup }), /token field/);
  await assert.rejects(assertSafeUrl('http://localhost:9000/mcp', { lookup }), /https/);
  assert.ok(await assertSafeUrl('https://crm.example/mcp', { lookup }));
  assert.ok(await assertSafeUrl('http://localhost:9000/mcp', { lookup, allowLocalHttp: true }));
});

test('people are mapped from different record shapes; no email, no import', () => {
  assert.deepEqual(mapPerson({ id: 't_1', first_name: 'Ana', last_name: 'Diaz', email: 'ANA@Example.org' }), { externalId: 't_1', email: 'ana@example.org', firstName: 'Ana', lastName: 'Diaz', zip: null });
  assert.equal(mapPerson({ id: 'p1', buyer: { name: 'Ben Okafor', email: 'ben@example.org', address: { postal_code: '30301' } } }).zip, '30301');
  assert.equal(mapPerson({ id: 'p1', buyer: { name: 'Ben Okafor', email: 'ben@example.org' } }).lastName, 'Okafor');
  assert.equal(mapPerson({ contact: { emailAddress: 'cy@example.org', firstName: 'Cy' } }).externalId, 'cy@example.org');
  assert.equal(mapPerson({ id: 'x', name: 'No Email' }), null);
  assert.equal(mapPerson({ email: 'not-an-email' }), null);
  assert.deepEqual(findRecords({ data: [{ a: 1 }] }), [{ a: 1 }]);
  assert.deepEqual(findRecords({ total: 1, people: [{ a: 1 }] }), [{ a: 1 }]);
  assert.deepEqual(findRecords([{ a: 1 }]), [{ a: 1 }]);
});

test('only tools that read data can be run', () => {
  assert.ok(canCallTool({ name: 'list_contacts' }));
  assert.ok(canCallTool({ name: 'searchMembers' }));
  assert.ok(canCallTool({ name: 'anything', readOnly: true }));
  for (const name of ['delete_contact', 'create_payment', 'update_member', 'send_email']) assert.equal(canCallTool({ name }), false, name);
});

test('event types cover all 4Ws, not just runs', () => {
  const gatherings = EVENT_TYPES.filter((t) => !isMovementType(t));
  assert.ok(gatherings.length >= 6);
  for (const w of ['wellness', 'wealth', 'wisdom', 'work']) assert.ok(gatherings.some((t) => t.fits.includes(w)), w);
  assert.ok(isMovementType(getEventType('5k')));
  assert.equal(isMovementType(getEventType('career-fair')), false);
});

/** A tiny fake MCP server: JSON or SSE answers, session id, bearer check. */
function fakeMcp({ sse = false, token = 'tok', people = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const msg = JSON.parse(init.body);
    calls.push({ url: String(url), msg, headers: init.headers });
    const reply = (obj, extra = {}) => {
      const text = sse ? `event: message\ndata: ${JSON.stringify(obj)}\n\n` : JSON.stringify(obj);
      return new Response(text, { status: 200, headers: { 'content-type': sse ? 'text/event-stream' : 'application/json', 'mcp-session-id': 'sess-1', ...extra } });
    };
    if (init.headers.Authorization !== `Bearer ${token}`) return new Response('no', { status: 401 });
    if (!('id' in msg)) return new Response(null, { status: 202 });
    if (msg.method === 'initialize') return reply({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'Fake CRM' }, capabilities: {} } });
    if (msg.method === 'tools/list') return reply({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'list_members', description: 'Members' }, { name: 'delete_member' }] } });
    if (msg.method === 'tools/call') return reply({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify({ members: people }) }] } });
    return reply({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'nope' } });
  };
  return { fetchImpl, calls };
}

test('MCP client: initialize, list tools, call a tool, over JSON and SSE', async () => {
  for (const sse of [false, true]) {
    const f = fakeMcp({ sse, people: [{ id: 1, email: 'a@example.org', first_name: 'A' }] });
    const c = mcpClient('https://crm.example/mcp', 'tok', { fetchImpl: f.fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] });
    const { serverInfo, tools } = await c.listTools();
    assert.equal(serverInfo.name, 'Fake CRM');
    assert.deepEqual(tools.map((t) => t.name), ['list_members', 'delete_member']);
    assert.equal(f.calls.find((x) => x.msg.method === 'tools/list').headers['Mcp-Session-Id'], 'sess-1');
    const recs = await c.callTool('list_members', {});
    assert.equal(recs[0].email, 'a@example.org');
  }
  const bad = fakeMcp({ token: 'other' });
  await assert.rejects(mcpClient('https://crm.example/mcp', 'tok', { fetchImpl: bad.fetchImpl, lookup: async () => [{ address: '93.184.216.34' }] }).listTools(), /didn’t accept/);
});

// ---------- API (real database) ----------

const dbCfg = process.env.TEST_DATABASE_URL
  ? { uri: process.env.TEST_DATABASE_URL }
  : { host: '127.0.0.1', port: 3306, database: 'eventos_test', user: 'eventos', password: 'devpass' };
let pool, server, base, available = true;
const ext = { calls: [], zeffy: [], givebutter: [], mcpPeople: [] };

async function fakeFetch(url, init = {}) {
  const u = String(url);
  ext.calls.push({ url: u, init });
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://api.zeffy.com/api/v1/campaigns')) return init.headers.Authorization === 'Bearer zf_good' ? json({ data: [], has_more: false }) : json({ error: 'unauthorized' }, 401);
  if (u.startsWith('https://api.zeffy.com/api/v1/payments')) return json({ data: ext.zeffy, has_more: false, next_cursor: null });
  if (u.startsWith('https://api.givebutter.com/v1/campaigns')) return json({ data: [] });
  if (u.startsWith('https://api.givebutter.com/v1/tickets')) return json({ data: ext.givebutter, links: { next: null }, meta: { last_page: 1 } });
  if (u.startsWith('http://localhost:9/mcp')) return fakeMcp({ people: ext.mcpPeople }).fetchImpl(url, init);
  return json({ error: 'unexpected' }, 404);
}

function client() {
  const cookies = {};
  const call = async (method, path, body) => {
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'eventos', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) {
      const [kv] = set.split(';');
      const i = kv.indexOf('=');
      cookies[kv.slice(0, i)] = kv.slice(i + 1);
    }
    return { status: res.status, body: (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text() };
  };
  return { get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}

async function member(email, role) {
  await pool.query("INSERT INTO users (id, email, display_name, password_hash, status) VALUES (?, ?, 'Test', ?, 'active')", [`usr_${role}`, email, await bcrypt.hash('correct horse battery', 4)]);
  await pool.query('INSERT INTO memberships (organization_id, user_id, role) VALUES (?, ?, ?)', ['org_c', `usr_${role}`, role]);
  const c = client();
  const l = await c.post('/api/auth/login', { email, password: 'correct horse battery' });
  assert.equal(l.status, 200, JSON.stringify(l.body));
  return c;
}

let owner, viewer, eventId, gatheringId;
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
  const db = makeDb(pool);
  const cfg = loadConfig({ publicUrl: 'http://localhost:3999', db: dbCfg, rateLimitScale: 100 });
  const mailer = { configured: true, async send() {} };
  const app = createApp({ db, cfg, mailer, outbox: createOutbox(db, mailer), fetchImpl: fakeFetch });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  await pool.query("INSERT INTO organizations (id, name, tier, settings) VALUES ('org_c', 'Test Nonprofit', 'pro', '{}')");
  owner = await member('owner@example.org', 'owner');
  viewer = await member('viewer@example.org', 'viewer');
  const e1 = await owner.post('/api/events', { name: 'Money Moves Workshop', typeId: 'money-workshop', format: 'physical', fourWs: ['wealth'], primaryW: 'wealth', date: '2027-05-01', location: 'Library', expected: 40, price: 0, features: ['registration'], sponsors: [] });
  assert.equal(e1.status, 201, JSON.stringify(e1.body));
  gatheringId = e1.body.event.id;
  eventId = gatheringId;
});
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  if (pool) await pool.end();
});
const t = (name, fn) => test(name, async (ctx) => (available ? fn(ctx) : ctx.skip('no test database')));

t('Integrations list groups connectors and states planned ones honestly', async () => {
  const r = await owner.get('/api/integrations');
  assert.equal(r.status, 200);
  const ids = r.body.integrations.map((i) => i.id);
  for (const id of ['stripe', 'runsignup', 'zeffy', 'givebutter', 'hubspot', 'bloomerang']) assert.ok(ids.includes(id), id);
  assert.equal(r.body.integrations.find((i) => i.id === 'bloomerang').status, 'planned');
  assert.equal(r.body.integrations.find((i) => i.id === 'runsignup').movementOnly, true);
  assert.deepEqual(r.body.mcpServers, []);
});

t('Zeffy and Givebutter keys are verified before saving; only owners connect', async () => {
  assert.equal((await viewer.put('/api/integrations/zeffy', { bearerKey: 'zf_good' })).status, 403);
  assert.equal((await owner.put('/api/integrations/zeffy', { bearerKey: 'zf_bad' })).status, 400);
  assert.equal((await owner.put('/api/integrations/zeffy', { bearerKey: 'zf_good' })).status, 200);
  assert.equal((await owner.put('/api/integrations/givebutter', { bearerKey: 'gb_key' })).status, 200);
  const [[row]] = await pool.query("SELECT secret_enc FROM integrations WHERE provider = 'zeffy'");
  assert.ok(!row.secret_enc.includes('zf_good'), 'stored encrypted');
});

t('Zeffy import: preview, then import buyers with marketing consent off; re-runs add only new people', async () => {
  ext.zeffy = [
    { id: 'pay_1', buyer: { first_name: 'Ana', last_name: 'Diaz', email: 'ana@example.org', address: { postal_code: '30301' } } },
    { id: 'pay_2', contact: { name: 'Ben Okafor', email: 'ben@example.org' } },
    { id: 'pay_3', note: 'no email here' },
  ];
  assert.equal((await owner.post(`/api/events/${eventId}/import/zeffy`, {})).status, 400);
  const pv = await owner.post(`/api/events/${eventId}/import/zeffy`, { campaignId: 'camp_123', dryRun: true });
  assert.equal(pv.status, 200, JSON.stringify(pv.body));
  assert.deepEqual([pv.body.fetched, pv.body.mapped, pv.body.skipped, pv.body.imported], [3, 2, 1, 0]);
  assert.ok(!JSON.stringify(pv.body).includes('@'), 'preview shows no emails');
  assert.ok(ext.calls.some((c) => c.url.includes('payments?campaign=camp_123&status=succeeded')));
  const go = await owner.post(`/api/events/${eventId}/import/zeffy`, { campaignId: 'camp_123' });
  assert.equal(go.body.imported, 2);
  const [rows] = await pool.query("SELECT email, zip, consent_marketing, source FROM registrations WHERE event_id = ? ORDER BY email", [eventId]);
  assert.deepEqual(rows.map((r) => [r.email, r.zip, r.consent_marketing, r.source]), [['ana@example.org', '30301', 0, 'zeffy'], ['ben@example.org', null, 0, 'zeffy']]);
  assert.equal((await owner.post(`/api/events/${eventId}/import/zeffy`, { campaignId: 'camp_123' })).body.imported, 0);
  assert.equal((await viewer.post(`/api/events/${eventId}/import/zeffy`, { campaignId: 'camp_123' })).status, 403);
});

t('Givebutter import filters by ticket name', async () => {
  ext.givebutter = [
    { id: 'tk_1', title: 'General admission', first_name: 'Cy', last_name: 'Lee', email: 'cy@example.org' },
    { id: 'tk_2', title: 'VIP table', first_name: 'Di', last_name: 'Ng', email: 'di@example.org' },
  ];
  const r = await owner.post(`/api/events/${eventId}/import/givebutter`, { ticketName: 'vip' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.fetched, r.body.imported], [1, 1]);
});

t('MCP server: connect (tools listed), import from a read tool, refuse write tools', async () => {
  assert.equal((await owner.post('/api/integrations/mcp', { name: 'Our CRM', url: 'https://10.0.0.5/mcp', token: 'tok' })).status, 400);
  const c = await owner.post('/api/integrations/mcp', { name: 'Our CRM', url: 'http://localhost:9/mcp', token: 'tok' });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.id, 'mcp:our-crm');
  const list = await owner.get('/api/integrations');
  assert.deepEqual(list.body.mcpServers[0].tools.map((x) => x.name), ['list_members', 'delete_member']);
  assert.ok(!JSON.stringify(list.body).includes('"tok"'), 'token never returned');
  ext.mcpPeople = [{ id: 'm1', email: 'eve@example.org', firstName: 'Eve', lastName: 'Ray' }];
  assert.equal((await owner.post(`/api/events/${eventId}/import/mcp:our-crm`, { tool: 'delete_member' })).status, 400);
  assert.equal((await owner.post(`/api/events/${eventId}/import/mcp:our-crm`, { tool: 'list_members', args: '{bad json' })).status, 400);
  const r = await owner.post(`/api/events/${eventId}/import/mcp:our-crm`, { tool: 'list_members', args: '{"segment":"members"}' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.imported, 1);
  const [[audit]] = await pool.query("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'import.mcp:our-crm'");
  assert.equal(Number(audit.n), 1);
  assert.equal((await owner.del('/api/integrations/mcp:our-crm')).status, 200);
});
