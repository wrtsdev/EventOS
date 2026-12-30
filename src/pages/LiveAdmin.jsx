import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { ROLES } from '../domain/access.js';
import { Card } from '../components/ui.jsx';

import { CONNECTOR_GROUPS, CONNECTORS, FIELD_LABELS } from '../integrations/catalog.js';

function copyText(t, toast) {
  try {
    navigator.clipboard.writeText(t);
    toast('Copied');
  } catch {
    /* ignore */
  }
}

export function TeamCard() {
  const { can, toast, me } = useStore();
  const admin = can('org.admin');
  const [data, setData] = useState(null);
  const [inv, setInv] = useState({ email: '', role: 'coordinator' });
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('/members').then(setData).catch((e) => setData({ error: e.message })), []);
  useEffect(() => { load(); }, [load]);

  const invite = async (e) => {
    e.preventDefault();
    setBusy(true);
    setLink('');
    try {
      const r = await api('/members/invite', { method: 'POST', body: inv });
      if (r.link) setLink(r.link);
      toast(r.emailed ? `Invitation emailed to ${inv.email}` : 'Invitation created. Email isn’t set up, so share the link below.');
      setInv((x) => ({ ...x, email: '' }));
      load();
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  };
  const setRole = (id, role) => api(`/members/${id}`, { method: 'PATCH', body: { role } }).then(load).catch((e) => toast(e.message));
  const remove = (m) => {
    if (!window.confirm(`Remove ${m.email} from this organization?`)) return;
    api(`/members/${m.id}`, { method: 'DELETE' }).then(load).catch((e) => toast(e.message));
  };

  return (
    <Card title="Team and roles">
      {!data ? <p className="muted">Loading…</p> : data.error ? <p className="muted">{data.error}</p> : (
        <div className="stack">
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th>Person</th><th>Role</th><th /></tr></thead>
              <tbody>
                {data.members.map((m) => (
                  <tr key={m.id}>
                    <td><strong>{m.name || m.email}</strong>{m.name && <div className="small muted">{m.email}</div>}</td>
                    <td>
                      {admin && m.id !== me?.user?.id
                        ? <select className="inline-input" aria-label={`Role for ${m.email}`} value={m.role} onChange={(e) => setRole(m.id, e.target.value)}>{Object.entries(ROLES).map(([id, r]) => <option key={id} value={id}>{r.label}</option>)}</select>
                        : ROLES[m.role]?.label ?? m.role}
                    </td>
                    <td className="r">{admin && m.id !== me?.user?.id && <button className="btn btn-ghost btn-sm" onClick={() => remove(m)}>Remove</button>}</td>
                  </tr>
                ))}
                {data.invites.map((i) => (
                  <tr key={i.email}><td className="muted">{i.email}</td><td className="muted">{ROLES[i.role]?.label} · invited</td><td /></tr>
                ))}
              </tbody>
            </table>
          </div>
          {admin && (
            <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={invite}>
              <div className="field" style={{ flex: 2, minWidth: 200 }}><label htmlFor="inv-email">Invite by email</label><input id="inv-email" className="input" type="email" value={inv.email} onChange={(e) => setInv((x) => ({ ...x, email: e.target.value }))} /></div>
              <div className="field" style={{ flex: 1, minWidth: 150 }}><label htmlFor="inv-role">Role</label><select id="inv-role" className="select" value={inv.role} onChange={(e) => setInv((x) => ({ ...x, role: e.target.value }))}>{Object.entries(ROLES).map(([id, r]) => <option key={id} value={id}>{r.label}</option>)}</select></div>
              <button className="btn btn-primary btn-sm" disabled={busy || !inv.email}>Send invite</button>
            </form>
          )}
          {link && (
            <div className="info small stack" style={{ gap: 6 }}>
              <span>Share this one-time link with the person you invited (valid 7 days):</span>
              <code style={{ wordBreak: 'break-all' }}>{link}</code>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(link, toast)}>Copy link</button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function McpSection({ data, admin, load, toast }) {
  const [form, setForm] = useState({ name: '', url: '', token: '' });
  const [busy, setBusy] = useState('');
  const add = async (e) => {
    e.preventDefault();
    setBusy('add');
    try {
      const r = await api('/integrations/mcp', { method: 'POST', body: form });
      toast(`Connected · ${r.tools.length} tools found`);
      setForm({ name: '', url: '', token: '' });
      load();
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy('');
    }
  };
  const refresh = async (id) => {
    setBusy(id);
    try {
      const r = await api(`/integrations/${encodeURIComponent(id)}/refresh`, { method: 'POST', body: {} });
      toast(`${r.tools.length} tools`);
      load();
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy('');
    }
  };
  const remove = (id) => {
    if (!window.confirm('Disconnect this MCP server? Its saved token is deleted.')) return;
    api(`/integrations/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(load).catch((err) => toast(err.message));
  };
  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="small muted">Keep members in a CRM or tool EventOS doesn’t connect to yet? If it has an MCP server (its own, or through a connector platform), connect it here. EventOS lists its tools and can import people from tools that read data. It never runs tools that change your data.</p>
      {data.mcpServers.map((m) => (
        <div key={m.id} className="stack" style={{ gap: 6, padding: 12, border: '1px solid var(--line)', borderRadius: 'var(--r-sm)' }}>
          <div className="spread">
            <div className="min0"><strong>{m.name}</strong> <span className="pill good">Connected</span><div className="small muted" style={{ overflowWrap: 'anywhere' }}>{m.serverName ? `${m.serverName} · ` : ''}{m.url}</div></div>
            {admin && <span className="row" style={{ gap: 6 }}><button className="btn btn-ghost btn-sm" onClick={() => remove(m.id)}>Disconnect</button><button className="btn btn-secondary btn-sm" disabled={busy === m.id} onClick={() => refresh(m.id)}>Refresh tools</button></span>}
          </div>
          <details><summary className="small">{m.tools.length} tools</summary><ul className="list-plain small" style={{ marginTop: 6, gap: 4 }}>{m.tools.map((t) => <li key={t.name}><code>{t.name}</code>{t.description ? ` · ${t.description}` : ''}</li>)}</ul></details>
        </div>
      ))}
      {admin && (
        <form className="stack" style={{ gap: 8 }} onSubmit={add}>
          <div className="form-grid">
            <div className="field"><label htmlFor="mcp-name">Name</label><input id="mcp-name" className="input" placeholder="Our CRM" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div className="field"><label htmlFor="mcp-url">Server address</label><input id="mcp-url" className="input" inputMode="url" placeholder="https://…/mcp" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value.trim() })} /></div>
            <div className="field full"><label htmlFor="mcp-token">Access token (if the server needs one)</label><input id="mcp-token" className="input" type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value.trim() })} /><span className="small muted">Sent as a bearer token. Stored encrypted and never shown again.</span></div>
          </div>
          <div><button className="btn btn-primary btn-sm" disabled={busy === 'add' || !form.name || !form.url}>{busy === 'add' ? 'Checking…' : 'Connect MCP server'}</button></div>
        </form>
      )}
    </div>
  );
}

export function IntegrationsCard() {
  const { can, toast } = useStore();
  const admin = can('org.admin');
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [vals, setVals] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api('/integrations').then(setData).catch((e) => setData({ error: e.message })), []);
  useEffect(() => { load(); }, [load]);

  const save = async (id) => {
    setBusy(true);
    try {
      await api(`/integrations/${id}`, { method: 'PUT', body: vals });
      toast('Connected');
      setOpen(null);
      setVals({});
      load();
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  const disconnect = (id) => {
    if (!window.confirm('Disconnect this integration? Saved credentials are deleted.')) return;
    api(`/integrations/${id}`, { method: 'DELETE' }).then(load).catch((e) => toast(e.message));
  };

  const row = (i) => {
    const c = CONNECTORS.find((x) => x.id === i.id);
    const planned = i.status === 'planned';
    return (
      <section key={i.id} className="stack" style={{ gap: 8, paddingBottom: 12, borderBottom: '1px solid var(--line)' }}>
        <div className="spread">
          <div className="min0">
            <strong>{i.label}</strong>{' '}
            <span className={`pill ${i.connected ? 'good' : planned ? 'plain neutral' : 'neutral'}`}>{i.connected ? 'Connected' : planned ? 'Coming next' : 'Not connected'}</span>
            {i.movementOnly && <span className="pill plain neutral" style={{ marginLeft: 6 }}>Runs and walks</span>}
            <div className="small muted">{c?.blurb}{planned ? ' Until then, connect it through an MCP server below if it has one.' : ''}{i.connected && i.settings?.last4?.length ? ` Key ends ${i.settings.last4[0]}.` : ''}</div>
          </div>
          {admin && !planned && (
            <span className="row" style={{ gap: 6 }}>
              {i.connected && <button className="btn btn-ghost btn-sm" onClick={() => disconnect(i.id)}>Disconnect</button>}
              <button className="btn btn-secondary btn-sm" onClick={() => { setOpen(open === i.id ? null : i.id); setVals({}); }}>{i.connected ? 'Update keys' : 'Connect'}</button>
            </span>
          )}
        </div>
        {i.id === 'stripe' && (
          <div className="small muted stack" style={{ gap: 6 }}>
            <span>Webhook endpoint: add it in Stripe → Developers → Webhooks for <code>checkout.session.completed</code> and <code>checkout.session.expired</code>.</span>
            <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
              <code className="copy-code" style={{ flex: 1, minWidth: 0 }}>{data.webhookUrl}</code>
              <button className="btn btn-secondary btn-sm" onClick={() => copyText(data.webhookUrl, toast)}>Copy</button>
            </span>
          </div>
        )}
        {open === i.id && c?.fields && (
          <form className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); save(i.id); }}>
            {c.fields.map((f) => (
              <div key={f} className="field">
                <label htmlFor={`${i.id}-${f}`}>{FIELD_LABELS[f][0]}</label>
                <input id={`${i.id}-${f}`} className="input" type="password" autoComplete="off" value={vals[f] ?? ''} onChange={(e) => setVals((v) => ({ ...v, [f]: e.target.value.trim() }))} />
                {FIELD_LABELS[f][1] && <span className="small muted">{FIELD_LABELS[f][1]}</span>}
              </div>
            ))}
            <div className="row"><button className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Checking…' : 'Verify and save'}</button><span className="small muted">Keys are checked with the service, then stored encrypted. They are never shown again.</span></div>
          </form>
        )}
      </section>
    );
  };

  return (
    <Card title="Connected services">
      {!data ? <p className="muted">Loading…</p> : data.error ? <p className="muted">{data.error}</p> : (
        <div className="stack-lg">
          {CONNECTOR_GROUPS.map((g) => (
            <div key={g.id} className="stack" style={{ gap: 10 }}>
              <h3 className="eyebrow">{g.label}</h3>
              {g.id === 'mcp' ? <McpSection data={data} admin={admin} load={load} toast={toast} /> : data.integrations.filter((i) => i.group === g.id).map(row)}
            </div>
          ))}
          {!admin && <p className="small muted">Only the organization owner can connect services.</p>}
        </div>
      )}
    </Card>
  );
}

export function AuditCard() {
  const [rows, setRows] = useState(null);
  useEffect(() => { api('/audit').then((r) => setRows(r.entries)).catch(() => setRows([])); }, []);
  return (
    <Card title="Activity log">
      {!rows ? <p className="muted">Loading…</p> : !rows.length ? <p className="muted">No activity yet.</p> : (
        <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
          <table className="t">
            <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
            <tbody>
              {rows.map((r) => <tr key={r.id}><td className="small">{new Date(r.at).toLocaleString()}</td><td className="small">{r.email ?? 'System'}</td><td className="small">{r.action}{r.entityId ? ` · ${r.entityId}` : ''}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
