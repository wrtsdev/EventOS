// Outside data sources beyond RunSignup: Zeffy, Givebutter and any MCP server an
// organization connects (its own, a vendor's, or a connector platform's).
//
// Safety for calls to addresses an organization types in (MCP servers):
//  * HTTPS only (plain http only to localhost outside production).
//  * The host must resolve to public addresses: no private, loopback,
//    link-local or metadata ranges, so EventOS can't be pointed at its own network.
//  * No redirects followed, a 15-second timeout and a 2 MB response cap.
// People imported from any source get marketing consent off: we never assume it.
//
// Proprietary and confidential. © We Run These Streetz LLC.

import dns from 'node:dns/promises';
import net from 'node:net';

const TIMEOUT_MS = 15000;
const MAX_BYTES = 2 * 1024 * 1024;

// ---------- Network guard ----------

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

/** Throws unless the URL is safe for the server to call. */
export async function assertSafeUrl(raw, { allowLocalHttp = false, lookup = dns.lookup } = {}) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw Object.assign(new Error('Enter a full web address, like https://example.com/mcp.'), { status: 400 });
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.username || u.password) throw Object.assign(new Error('Put credentials in the token field, not in the address.'), { status: 400 });
  if (allowLocalHttp && local) return u;
  if (u.protocol !== 'https:') throw Object.assign(new Error('The address must start with https://.'), { status: 400 });
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw Object.assign(new Error('That address could not be found.'), { status: 400 });
  if (addrs.some((a) => isPrivateAddress(a.address))) throw Object.assign(new Error('That address points to a private network, which EventOS can’t call.'), { status: 400 });
  return u;
}

async function readCapped(res) {
  const reader = res.body?.getReader?.();
  if (!reader) return res.text();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      reader.cancel().catch(() => {});
      throw Object.assign(new Error('The service sent more data than EventOS accepts in one call.'), { status: 502 });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

async function call(fetchImpl, url, init, label) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw Object.assign(new Error(`${label} didn’t answer (${e.name === 'TimeoutError' ? 'timed out' : 'connection failed'}).`), { status: 502 });
  }
  if (res.status >= 300 && res.status < 400) throw Object.assign(new Error(`${label} tried to redirect, which EventOS doesn’t follow.`), { status: 502 });
  const text = await readCapped(res);
  return { res, text };
}

// ---------- Mapping people from any source ----------

const NESTS = ['buyer', 'contact', 'donor', 'attendee', 'payer', 'customer', 'person', 'supporter', 'user', 'participant', 'billing_details', 'billing'];
const pick = (o, keys) => {
  for (const k of keys) {
    const v = o?.[k];
    if (v != null && typeof v !== 'object' && String(v).trim()) return String(v).trim();
  }
  return null;
};

/**
 * Finds a person in a record from any source: email, first and last name, ZIP
 * and an id. Looks one level into common nested objects (buyer, contact, …).
 */
export function mapPerson(rec) {
  if (!rec || typeof rec !== 'object') return null;
  const scopes = [rec, ...NESTS.map((k) => rec[k]).filter((x) => x && typeof x === 'object')];
  const get = (keys) => {
    for (const s of scopes) {
      const v = pick(s, keys);
      if (v) return v;
    }
    return null;
  };
  const email = get(['email', 'email_address', 'emailAddress', 'primary_email', 'Email']);
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
  let first = get(['first_name', 'firstName', 'firstname', 'given_name', 'FirstName']);
  let last = get(['last_name', 'lastName', 'lastname', 'family_name', 'LastName']);
  if (!first) {
    const full = get(['name', 'full_name', 'fullName', 'display_name']);
    if (full) {
      const [f, ...rest] = full.split(/\s+/);
      first = f;
      last = last || rest.join(' ');
    }
  }
  const addressScopes = scopes.flatMap((s) => [s, s.address, s.billing_address, s.mailing_address].filter((x) => x && typeof x === 'object'));
  let zip = null;
  for (const s of addressScopes) zip = zip || pick(s, ['zip', 'zipcode', 'zip_code', 'postal_code', 'postalCode', 'postcode']);
  const id = pick(rec, ['id', 'uuid', 'ticket_id', 'payment_id', 'contact_id']) || email.toLowerCase();
  return { externalId: id.slice(0, 120), email: email.toLowerCase().slice(0, 254), firstName: (first || 'Guest').slice(0, 100), lastName: (last || '-').slice(0, 100), zip: zip ? zip.slice(0, 12) : null };
}

/** The list of records inside an API or tool response, wherever it is. */
export function findRecords(body) {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return [];
  for (const k of ['data', 'items', 'results', 'records', 'payments', 'contacts', 'tickets', 'attendees', 'members', 'participants']) if (Array.isArray(body[k])) return body[k];
  const firstArray = Object.values(body).find((v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object'));
  return firstArray ?? [];
}

// ---------- Zeffy (read-only public API, beta) ----------

const ZEFFY = 'https://api.zeffy.com/api/v1';
export async function verifyZeffy(key, fetchImpl = fetch) {
  const { res } = await call(fetchImpl, `${ZEFFY}/campaigns?limit=1`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } }, 'Zeffy');
  if (!res.ok) throw Object.assign(new Error(res.status === 401 || res.status === 403 ? 'Zeffy didn’t accept this API key.' : `Zeffy returned ${res.status}.`), { status: 400 });
}

/** Succeeded payments (ticket purchases and donations) for one campaign. */
export async function fetchZeffy(key, { campaignId }, fetchImpl = fetch) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ campaign: campaignId, status: 'succeeded', limit: '100' });
    if (cursor) q.set('starting_after', cursor);
    const { res, text } = await call(fetchImpl, `${ZEFFY}/payments?${q}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } }, 'Zeffy');
    if (res.status === 429) throw Object.assign(new Error('Zeffy is rate-limiting requests. Try again in a minute.'), { status: 502 });
    if (!res.ok) throw Object.assign(new Error(`Zeffy returned ${res.status}.`), { status: 502 });
    const body = JSON.parse(text || '{}');
    out.push(...findRecords(body));
    if (!body.has_more || !body.next_cursor) break;
    cursor = body.next_cursor;
  }
  return out;
}

// ---------- Givebutter ----------

const GIVEBUTTER = 'https://api.givebutter.com/v1';
export async function verifyGivebutter(key, fetchImpl = fetch) {
  const { res } = await call(fetchImpl, `${GIVEBUTTER}/campaigns`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } }, 'Givebutter');
  if (!res.ok) throw Object.assign(new Error(res.status === 401 ? 'Givebutter didn’t accept this API key.' : `Givebutter returned ${res.status}.`), { status: 400 });
}

/** Ticket holders; optionally only tickets whose name contains `ticketName`. */
export async function fetchGivebutter(key, { ticketName = '' }, fetchImpl = fetch) {
  const out = [];
  const match = ticketName.trim().toLowerCase();
  for (let page = 1; page <= 50; page++) {
    const { res, text } = await call(fetchImpl, `${GIVEBUTTER}/tickets?page=${page}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } }, 'Givebutter');
    if (!res.ok) throw Object.assign(new Error(`Givebutter returned ${res.status}.`), { status: 502 });
    const body = JSON.parse(text || '{}');
    const rows = Array.isArray(body.data) ? body.data : [];
    out.push(...rows.filter((t) => !match || String(t.title || t.name || '').toLowerCase().includes(match)));
    if (!body.links?.next || page >= (body.meta?.last_page ?? page)) break;
  }
  return out;
}

// ---------- MCP (Streamable HTTP transport, JSON-RPC 2.0) ----------

function parseRpc(text, contentType) {
  if (/text\/event-stream/.test(contentType || '')) {
    const msgs = text.split(/\r?\n\r?\n/).map((block) => block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('')).filter(Boolean);
    for (const m of msgs.reverse()) {
      try {
        const j = JSON.parse(m);
        if (j.result !== undefined || j.error) return j;
      } catch {
        /* skip non-JSON events */
      }
    }
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A small MCP client: initialize, then list tools or call one. */
export function mcpClient(url, token, { fetchImpl = fetch, allowLocalHttp = false, lookup } = {}) {
  let session = null;
  let n = 0;
  const post = async (method, params, notify = false) => {
    await assertSafeUrl(url, { allowLocalHttp, lookup });
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (session) headers['Mcp-Session-Id'] = session;
    const body = notify ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id: ++n, method, params };
    const { res, text } = await call(fetchImpl, url, { method: 'POST', headers, body: JSON.stringify(body) }, 'The MCP server');
    session = res.headers.get?.('mcp-session-id') || session;
    if (notify) return null;
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('The MCP server didn’t accept this token.'), { status: 400 });
    if (!res.ok) throw Object.assign(new Error(`The MCP server returned ${res.status}.`), { status: 502 });
    const msg = parseRpc(text, res.headers.get?.('content-type'));
    if (!msg) throw Object.assign(new Error('The MCP server sent an answer EventOS couldn’t read.'), { status: 502 });
    if (msg.error) throw Object.assign(new Error(`MCP error: ${String(msg.error.message || msg.error.code).slice(0, 200)}`), { status: 502 });
    return msg.result;
  };
  const init = async () => {
    const r = await post('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'EventOS', version: '1.0' } });
    await post('notifications/initialized', {}, true);
    return r;
  };
  return {
    async listTools() {
      const info = await init();
      const tools = [];
      let cursor;
      for (let i = 0; i < 10; i++) {
        const r = await post('tools/list', cursor ? { cursor } : {});
        tools.push(...(r?.tools ?? []));
        cursor = r?.nextCursor;
        if (!cursor) break;
      }
      return { serverInfo: info?.serverInfo ?? null, tools: tools.slice(0, 200).map((t) => ({ name: String(t.name).slice(0, 120), description: String(t.description || '').slice(0, 300), readOnly: Boolean(t.annotations?.readOnlyHint) })) };
    },
    async callTool(name, args) {
      await init();
      const r = await post('tools/call', { name, arguments: args ?? {} });
      if (r?.isError) throw Object.assign(new Error(`The tool reported an error: ${String(r.content?.[0]?.text || '').slice(0, 200)}`), { status: 502 });
      if (r?.structuredContent) return findRecords(r.structuredContent);
      for (const c of r?.content ?? []) {
        if (c.type !== 'text') continue;
        try {
          const recs = findRecords(JSON.parse(c.text));
          if (recs.length) return recs;
        } catch {
          /* not JSON */
        }
      }
      return [];
    },
  };
}
