import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../store.jsx';
import { api } from '../../api.js';
import { downloadFile } from '../../native.js';
import { formatMoney } from '../../domain/metrics.js';
import { Card, Stat, NoAccess } from '../../components/ui.jsx';
import { getEventType, isMovementType } from '../../domain/catalog.js';

/** Bring people in from Zeffy, Givebutter or a connected MCP server: preview, then import. */
function ImportSources({ event, sources, onDone, toast }) {
  const [pick, setPick] = useState(sources[0]?.id ?? '');
  const [vals, setVals] = useState({});
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const src = sources.find((x) => x.id === pick);
  useEffect(() => { setPreview(null); setVals({}); }, [pick]);
  const run = async (dryRun) => {
    setBusy(true);
    try {
      const r = await api(`/events/${event.id}/import/${encodeURIComponent(pick)}`, { method: 'POST', body: { ...vals, dryRun } });
      if (dryRun) setPreview(r);
      else {
        toast(`${src.label}: ${r.imported} new of ${r.mapped} people imported`);
        setPreview(null);
        onDone();
      }
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k) => (e) => { setVals((v) => ({ ...v, [k]: e.target.value })); setPreview(null); };
  if (!sources.length) return <p className="small muted">Connect Zeffy, Givebutter or your CRM’s MCP server in Settings → Integrations to bring in people who registered somewhere else.</p>;
  return (
    <div className="stack" style={{ gap: 10 }}>
      {sources.length > 1 && (
        <div className="seg" role="group" aria-label="Source">{sources.map((x) => <button key={x.id} aria-pressed={pick === x.id} onClick={() => setPick(x.id)}>{x.label}</button>)}</div>
      )}
      {pick === 'zeffy' && <div className="field"><label htmlFor="zf-c">Zeffy campaign ID</label><input id="zf-c" className="input" value={vals.campaignId ?? ''} onChange={set('campaignId')} /><span className="small muted">Imports buyers from that campaign’s completed payments.</span></div>}
      {pick === 'givebutter' && <div className="field"><label htmlFor="gb-t">Ticket name contains (optional)</label><input id="gb-t" className="input" value={vals.ticketName ?? ''} onChange={set('ticketName')} /><span className="small muted">Leave empty to import every Givebutter ticket holder.</span></div>}
      {src?.tools && (
        <>
          <div className="field"><label htmlFor="mcp-tool">Tool that lists people</label><select id="mcp-tool" className="input" value={vals.tool ?? ''} onChange={set('tool')}><option value="">Choose</option>{src.tools.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}</select></div>
          <div className="field"><label htmlFor="mcp-args">Tool options (JSON, optional)</label><input id="mcp-args" className="input" placeholder='{"campaign_id": "123"}' value={vals.args ?? ''} onChange={set('args')} /></div>
        </>
      )}
      {preview && (
        <div className="info small" role="status">
          Found {preview.fetched} records: <strong>{preview.mapped} people with an email</strong>{preview.skipped ? `, ${preview.skipped} skipped (no email)` : ''}.
          {preview.sample.length > 0 && ` For example: ${preview.sample.map((p) => `${p.firstName} ${p.lastInitial}.`).join(', ')}.`} Imported people have marketing consent off until they opt in.
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn btn-secondary btn-sm" disabled={busy || (pick === 'zeffy' && !vals.campaignId) || (src?.tools && !vals.tool)} onClick={() => run(true)}>{busy && !preview ? 'Checking…' : 'Preview'}</button>
        <button className="btn btn-primary btn-sm" disabled={busy || !preview || !preview.mapped} onClick={() => run(false)}>{busy && preview ? 'Importing…' : `Import ${preview?.mapped ?? ''}`}</button>
      </div>
    </div>
  );
}

const PAY_TONE = { free: 'neutral', paid: 'good', pending: 'warn', failed: 'bad', refunded: 'neutral' };

export default function Participants({ event }) {
  const { isLive, can, toast, loadRows } = useStore();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [rs, setRs] = useState({ raceId: '', eventId: '' });
  const [busy, setBusy] = useState('');
  const [conn, setConn] = useState(null);
  const canView = can('participants.view');
  const canEdit = can('event.edit');
  const canCheckIn = canEdit || can('workforce.edit');

  useEffect(() => {
    if (isLive && canEdit) api('/integrations').then(setConn).catch(() => setConn(null));
  }, [isLive, canEdit]);
  const movement = isMovementType(getEventType(event.typeId));
  const connected = (id) => Boolean(conn?.integrations?.find((i) => i.id === id)?.connected);
  // RunSignup is for runs and walks; it stays available elsewhere only if this event already used it.
  const showRunSignup = movement || Boolean(event.runsignup);
  const otherSources = [
    ...['zeffy', 'givebutter'].filter(connected).map((id) => ({ id, label: id === 'zeffy' ? 'Zeffy' : 'Givebutter' })),
    ...(conn?.mcpServers ?? []).map((m) => ({ id: m.id, label: m.name, tools: m.tools })),
  ];

  const load = useCallback(async () => {
    try {
      const { registrations } = await api(`/events/${event.id}/registrations`);
      setList(registrations);
    } catch (e) {
      setError(e.message);
    }
  }, [event.id]);

  useEffect(() => {
    if (isLive && canView) load();
  }, [isLive, canView, load]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!list) return [];
    if (!s) return list;
    return list.filter((r) => `${r.firstName} ${r.lastName} ${r.email} ${r.team ?? ''}`.toLowerCase().includes(s));
  }, [list, q]);

  if (!isLive) {
    return <div className="empty">Participant lists come from real registrations. Sign in to a live organization and publish the event page to start taking registrations.</div>;
  }
  if (!canView) return <NoAccess what="the participant list" />;

  const counted = (list ?? []).filter((r) => r.paymentStatus === 'free' || r.paymentStatus === 'paid');
  const checkedIn = counted.filter((r) => r.checkedInAt).length;
  const revenue = counted.reduce((a, r) => a + r.amountCents + r.donationCents, 0) / 100;

  const toggle = async (r, key) => {
    const body = key === 'checkedIn' ? { checkedIn: !r.checkedInAt } : { finished: !r.finished };
    setList((l) => l.map((x) => (x.id === r.id ? { ...x, ...(key === 'checkedIn' ? { checkedInAt: body.checkedIn ? new Date().toISOString() : null } : { finished: body.finished }) } : x)));
    try {
      await api(`/registrations/${r.id}`, { method: 'PATCH', body });
      loadRows(event.id, true);
    } catch (e) {
      toast(e.message);
      load();
    }
  };

  const runImport = async () => {
    setBusy('runsignup');
    try {
      const r = await api(`/events/${event.id}/import/runsignup`, { method: 'POST', body: rs });
      toast(`RunSignup: ${r.imported} new of ${r.fetched} registrations imported`);
      await load();
      loadRows(event.id, true);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy('');
    }
  };
  const runSync = async () => {
    setBusy('hubspot');
    try {
      const r = await api(`/events/${event.id}/sync/hubspot`, { method: 'POST', body: {} });
      toast(`HubSpot: ${r.sent} contacts synced${r.withheld ? `, ${r.withheld} withheld (no marketing consent)` : ''}`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="stack-lg">
      <div className="spread">
        <div>
          <div className="eyebrow">Registrations</div>
          <h2 className="display" style={{ fontSize: 32 }}>Participants</h2>
        </div>
        <span className="row" style={{ gap: 6 }}>
          <button className="btn btn-ghost btn-sm" onClick={load}>Refresh</button>
          <button className="btn btn-secondary btn-sm" onClick={() => downloadFile(`/api/events/${event.id}/registrations.csv`, `${event.slug || 'participants'}-participants.csv`).catch((e) => { if (!/cancel/i.test(e.message)) toast(e.message); })}>Export CSV</button>
        </span>
      </div>

      {error && <div className="warn-box small">{error}</div>}

      <div className="grid-stats">
        <Stat label="Registered" value={counted.length} sub={event.cap ? `of ${event.cap} cap` : 'Confirmed'} />
        <Stat label="Checked in" value={checkedIn} sub={counted.length ? `${Math.round((checkedIn / counted.length) * 100)}%` : '—'} />
        <Stat label="Collected" value={formatMoney(revenue)} sub="Fees and donations" />
        <Stat label="Awaiting payment" value={(list ?? []).filter((r) => r.paymentStatus === 'pending').length} sub="Started checkout" />
      </div>

      <Card title="Everyone registered" aside={<input className="input" style={{ maxWidth: 220 }} placeholder="Search name, email, team" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search participants" />}>
        {list === null ? <p className="muted">Loading…</p> : !list.length ? (
          <p className="muted">No registrations yet. Publish the event page (Reports → Event page) and share the link, or import people from another platform below.</p>
        ) : (
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th>Name</th><th>Email</th><th>Team</th><th>Payment</th><th className="r">Paid</th><th>Source</th><th>Checked in</th><th>Finished</th></tr></thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontWeight: 600 }}>{r.firstName} {r.lastName}{!r.isAdult && <span className="small muted"> · minor</span>}</td>
                    <td className="small">{r.email}</td>
                    <td className="small">{r.team || '—'}</td>
                    <td><span className={`pill ${PAY_TONE[r.paymentStatus] ?? 'neutral'}`}>{r.paymentStatus}</span></td>
                    <td className="r">{formatMoney((r.amountCents + r.donationCents) / 100)}</td>
                    <td className="small">{r.source}</td>
                    <td>{canCheckIn ? <input type="checkbox" aria-label={`Checked in ${r.firstName}`} checked={Boolean(r.checkedInAt)} onChange={() => toggle(r, 'checkedIn')} /> : r.checkedInAt ? 'Yes' : '—'}</td>
                    <td>{canCheckIn ? <input type="checkbox" aria-label={`Finished ${r.firstName}`} checked={Boolean(r.finished)} onChange={() => toggle(r, 'finished')} /> : r.finished ? 'Yes' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canEdit && (
        <div className="grid-2">
          <Card title="Import from another platform">
            <ImportSources event={event} sources={otherSources} onDone={() => { load(); loadRows(event.id, true); }} toast={toast} />
          </Card>
          {showRunSignup && <Card title="Import from RunSignup">
            <p className="small muted">Already selling on RunSignup? Pull those registrations in. Re-running only adds new people.</p>
            <div className="row" style={{ alignItems: 'flex-end', marginTop: 10 }}>
              <div className="field" style={{ flex: 1, minWidth: 110 }}><label htmlFor="rs-race">Race ID</label><input id="rs-race" className="input" inputMode="numeric" value={rs.raceId} onChange={(e) => setRs((x) => ({ ...x, raceId: e.target.value.trim() }))} /></div>
              <div className="field" style={{ flex: 1, minWidth: 110 }}><label htmlFor="rs-ev">Event ID</label><input id="rs-ev" className="input" inputMode="numeric" value={rs.eventId} onChange={(e) => setRs((x) => ({ ...x, eventId: e.target.value.trim() }))} /></div>
              <button className="btn btn-secondary btn-sm" disabled={busy === 'runsignup' || !rs.raceId || !rs.eventId} onClick={runImport}>{busy === 'runsignup' ? 'Importing…' : 'Import'}</button>
            </div>
          </Card>}
          <Card title="Sync to HubSpot">
            <p className="small muted">Sends participants who agreed to marketing email to your HubSpot contacts, with event, ZIP and 4W interests. Others are never sent.</p>
            <button className="btn btn-secondary btn-sm" style={{ marginTop: 10 }} disabled={busy === 'hubspot'} onClick={runSync}>{busy === 'hubspot' ? 'Syncing…' : 'Sync consented contacts'}</button>
          </Card>
        </div>
      )}
    </div>
  );
}
