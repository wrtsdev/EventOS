// Admin center · Challenges: WISDOM (and later 4Ws) challenges configured as
// data, never code. Rules, options, codes, medal inventory, fulfillment,
// readers and reports. Every figure comes from live records.
// Proprietary and confidential. © We Run These Streetz LLC.

import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../store.jsx';
import { api } from '../../api.js';
import { Card, Stat, formatDate } from '../../components/ui.jsx';
import { GOAL_KINDS, METRIC_PRESETS, UNITS, validateRules, describeRules } from '../../domain/challengeRules.js';

const money = (c) => `$${((c ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dollarsToCents = (v) => (v === '' || v == null ? null : Math.round(Number(String(v).replace(/[^0-9.]/g, '')) * 100));
const STATUS_TONE = { draft: 'neutral', published: 'good', closed: 'warn', archived: 'neutral' };
const STATUS_LABEL = { draft: 'Draft', published: 'Open', closed: 'Registration closed', archived: 'Archived' };
const FUL_LABEL = { waiting_stock: 'Waiting for stock', allocated: 'Ready to send', shipped: 'Shipped', delivered: 'Delivered', picked_up: 'Picked up', canceled: 'Canceled' };
const BAND = { under_13: 'Under 13', '13_17': '13 to 17', adult: '18+' };
const toLocalInput = (iso) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');

function useAction() {
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn, okMsg) => {
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      if (okMsg) toast(okMsg);
      return r;
    } catch (e) {
      setError(e.body?.problems?.join(' ') || e.message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}
const Err = ({ error }) => (error ? <div className="warn-box small" role="alert">{error}</div> : null);

// ---------------------------------------------------------------------------
// List and create
// ---------------------------------------------------------------------------

function CreateChallenge({ templates, onCreated }) {
  const [orgs, setOrgs] = useState([]);
  const [f, setF] = useState({ template: templates[0]?.id ?? '', organizationId: '', name: '' });
  const { busy, error, run } = useAction();
  useEffect(() => { api('/platform/orgs').then((r) => setOrgs(r.orgs)).catch(() => {}); }, []);
  const submit = async (e) => {
    e.preventDefault();
    const r = await run(() => api('/platform/challenges', { method: 'POST', body: { ...f, template: f.template || undefined } }), 'Challenge created as a draft');
    if (r) onCreated(r.challenge.id);
  };
  return (
    <Card title="New challenge">
      <form className="stack" onSubmit={submit}>
        <div className="grid-2">
          <div className="field">
            <label htmlFor="nc-tpl">Start from</label>
            <select id="nc-tpl" className="input" value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })}>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              <option value="">Blank challenge</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="nc-org">Run by (its Stripe and HubSpot are used)</label>
            <select id="nc-org" className="input" value={f.organizationId} onChange={(e) => setF({ ...f, organizationId: e.target.value })}>
              <option value="">Choose an organization</option>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </div>
          {!f.template && <div className="field"><label htmlFor="nc-name">Name</label><input id="nc-name" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>}
        </div>
        <p className="small muted" style={{ margin: 0 }}>New challenges start as drafts with no options, dates or medal stock. You enter real prices, dates and quantities before opening registration.</p>
        <Err error={error} />
        <div><button className="btn btn-primary" disabled={busy || !f.organizationId}>{busy ? 'Creating…' : 'Create draft'}</button></div>
      </form>
    </Card>
  );
}

export default function Challenges() {
  const [list, setList] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(() => api('/platform/challenges').then(setList).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  if (openId) return <ChallengeDetail id={openId} onBack={() => { setOpenId(null); load(); }} />;
  if (error) return <p className="muted">{error}</p>;
  if (!list) return <p className="muted">Loading…</p>;
  return (
    <div className="stack-lg">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <p className="muted" style={{ margin: 0, maxWidth: '62ch' }}>Reading Is a Flex and future 4Ws challenges. Families register on the challenge page and log progress in their own dashboard at /my.</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCreating(!creating)}>{creating ? 'Close' : 'New challenge'}</button>
      </div>
      {creating && <CreateChallenge templates={list.templates} onCreated={(id) => setOpenId(id)} />}
      {list.challenges.length === 0 ? <p className="empty">No challenges yet.</p> : (
        <div className="table-wrap">
          <table className="t">
            <thead><tr><th>Challenge</th><th>Status</th><th>Run by</th><th className="r">Readers</th><th className="r">Completed</th><th /></tr></thead>
            <tbody>
              {list.challenges.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong><div className="small muted">/c/{c.slug}</div></td>
                  <td><span className={`pill ${STATUS_TONE[c.status]}`}>{STATUS_LABEL[c.status]}</span></td>
                  <td>{c.organizationName}</td>
                  <td className="r">{c.readers}</td>
                  <td className="r">{c.completed}</td>
                  <td className="r"><button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(c.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

const SECTIONS = [['setup', 'Setup'], ['rules', 'Rules'], ['options', 'Options and codes'], ['medals', 'Medals'], ['readers', 'Readers'], ['report', 'Reports']];

function ChallengeDetail({ id, onBack }) {
  const { me } = useStore();
  const [d, setD] = useState(null);
  const [section, setSection] = useState('setup');
  const [error, setError] = useState('');
  const load = useCallback(() => api(`/platform/challenges/${id}`).then(setD).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  if (error) return <p className="muted">{error}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const c = d.challenge;
  return (
    <div className="stack-lg">
      <div><button type="button" className="link-btn small" onClick={onBack}>← All challenges</button></div>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
        <div className="stack" style={{ gap: 4 }}>
          <h2 className="display" style={{ fontSize: 30, margin: 0 }}>{c.name}</h2>
          <span className="small muted">Run by {c.organizationName} · Rules version {c.rulesVersion} · <a href={d.publicUrl} target="_blank" rel="noreferrer">{d.publicUrl.replace(/^https?:\/\//, '')}</a></span>
        </div>
        <span className={`pill ${STATUS_TONE[c.status]}`}>{STATUS_LABEL[c.status]}</span>
      </div>
      <div className="subtabs" role="group" aria-label="Challenge sections">
        {SECTIONS.map(([k, label]) => <button key={k} type="button" aria-pressed={section === k} onClick={() => setSection(k)}>{label}</button>)}
      </div>
      {section === 'setup' && <Setup d={d} reload={load} isMaster={Boolean(me?.user?.isMaster)} />}
      {section === 'rules' && <RulesEditor d={d} reload={load} isMaster={Boolean(me?.user?.isMaster)} />}
      {section === 'options' && <Options d={d} reload={load} />}
      {section === 'medals' && <Medals d={d} reload={load} />}
      {section === 'readers' && <Readers d={d} />}
      {section === 'report' && <Report d={d} />}
    </div>
  );
}

// ----- Setup ---------------------------------------------------------------

function Setup({ d, reload, isMaster }) {
  const c = d.challenge;
  const [f, setF] = useState({
    name: c.name, slug: c.slug, tagline: c.tagline, description: c.description, contactEmail: c.contactEmail, timezone: c.timezone,
    startsOn: c.startsOn ?? '', endsOn: c.endsOn ?? '', registrationOpensAt: toLocalInput(c.registrationOpensAt), registrationClosesAt: toLocalInput(c.registrationClosesAt),
    ship: c.settings.fulfillment.ship, pickup: c.settings.fulfillment.pickup, medalLabel: c.settings.medalLabel, pickupNote: c.settings.pickupNote,
  });
  const save = useAction();
  const status = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    const body = {
      version: c.version, name: f.name, tagline: f.tagline, description: f.description, contactEmail: f.contactEmail, timezone: f.timezone,
      startsOn: f.startsOn || null, endsOn: f.endsOn || null,
      registrationOpensAt: f.registrationOpensAt ? new Date(f.registrationOpensAt).toISOString() : null,
      registrationClosesAt: f.registrationClosesAt ? new Date(f.registrationClosesAt).toISOString() : null,
      settings: { fulfillment: { ship: f.ship, pickup: f.pickup }, medalLabel: f.medalLabel, pickupNote: f.pickupNote },
      ...(c.status === 'draft' && f.slug !== c.slug ? { slug: f.slug } : {}),
    };
    if (await save.run(() => api(`/platform/challenges/${c.id}`, { method: 'PATCH', body }), 'Saved')) reload();
  };
  const move = async (to, msg) => { if (await status.run(() => api(`/platform/challenges/${c.id}/status`, { method: 'POST', body: { status: to } }), msg)) reload(); };
  return (
    <div className="stack-lg">
      <Card title="Status">
        <div className="stack">
          <p className="small muted" style={{ margin: 0 }}>
            {c.status === 'draft' && 'Drafts are hidden. Opening registration publishes the page at its web address.'}
            {c.status === 'published' && (c.registrationOpen ? 'The page is live and registration is open.' : 'The page is live. Registration opens or closes on the dates you set.')}
            {c.status === 'closed' && 'Registration is closed. Readers can still log reading through the end date.'}
            {c.status === 'archived' && 'Archived: hidden from everyone, including households.'}
          </p>
          {!d.integrations.stripe && <div className="note small">Stripe isn’t connected for {c.organizationName}. Free options and seat codes work; paid options need Stripe (Integrations, signed in to that organization). Stripe webhook address: <code>{d.webhookUrl}</code></div>}
          {!d.integrations.hubspot && <div className="note small">HubSpot isn’t connected for {c.organizationName}, so consented contacts wait in the queue until it is.</div>}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {['draft', 'closed'].includes(c.status) && <button type="button" className="btn btn-primary btn-sm" disabled={status.busy} onClick={() => move('published', 'Registration is open')}>Open registration</button>}
            {c.status === 'published' && <button type="button" className="btn btn-secondary btn-sm" disabled={status.busy} onClick={() => move('closed', 'Registration closed')}>Close registration</button>}
            {c.status === 'published' && <button type="button" className="btn btn-ghost btn-sm" disabled={status.busy} onClick={() => move('draft', 'Back to draft')}>Back to draft</button>}
            {isMaster && c.status !== 'archived' && <button type="button" className="btn btn-ghost btn-sm" disabled={status.busy} onClick={() => confirm('Archive this challenge? It disappears for households too.') && move('archived', 'Archived')}>Archive</button>}
            {isMaster && c.status === 'archived' && <button type="button" className="btn btn-ghost btn-sm" disabled={status.busy} onClick={() => move('draft', 'Restored as a draft')}>Restore as draft</button>}
          </div>
          <Err error={status.error} />
        </div>
      </Card>
      <Card title="Details">
        <form className="stack" onSubmit={submit}>
          <div className="grid-2">
            <div className="field"><label htmlFor="s-name">Name</label><input id="s-name" className="input" value={f.name} onChange={set('name')} /></div>
            <div className="field"><label htmlFor="s-slug">Web address (/c/…)</label><input id="s-slug" className="input" value={f.slug} onChange={set('slug')} disabled={c.status !== 'draft'} /></div>
            <div className="field"><label htmlFor="s-tag">Tagline</label><input id="s-tag" className="input" value={f.tagline} onChange={set('tagline')} /></div>
            <div className="field"><label htmlFor="s-contact">Contact email shown to families</label><input id="s-contact" className="input" type="email" value={f.contactEmail} onChange={set('contactEmail')} /></div>
            <div className="field"><label htmlFor="s-start">Challenge starts</label><input id="s-start" className="input" type="date" value={f.startsOn} onChange={set('startsOn')} /></div>
            <div className="field"><label htmlFor="s-end">Challenge ends</label><input id="s-end" className="input" type="date" value={f.endsOn} onChange={set('endsOn')} /></div>
            <div className="field"><label htmlFor="s-ro">Registration opens (optional)</label><input id="s-ro" className="input" type="datetime-local" value={f.registrationOpensAt} onChange={set('registrationOpensAt')} /></div>
            <div className="field"><label htmlFor="s-rc">Registration closes (optional)</label><input id="s-rc" className="input" type="datetime-local" value={f.registrationClosesAt} onChange={set('registrationClosesAt')} /></div>
            <div className="field"><label htmlFor="s-tz">Time zone for “today”</label><input id="s-tz" className="input" value={f.timezone} onChange={set('timezone')} /></div>
            <div className="field"><label htmlFor="s-medal">Medal name</label><input id="s-medal" className="input" value={f.medalLabel} onChange={set('medalLabel')} /></div>
          </div>
          <div className="field"><label htmlFor="s-desc">Description</label><textarea id="s-desc" className="input textarea" rows={5} value={f.description} onChange={set('description')} /></div>
          <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 6 }}>
            <legend className="small" style={{ fontWeight: 700, marginBottom: 6 }}>How finishers get medals</legend>
            <label className="check-row"><input type="checkbox" checked={f.ship} onChange={set('ship')} />By mail</label>
            <label className="check-row"><input type="checkbox" checked={f.pickup} onChange={set('pickup')} />Pickup</label>
            {f.pickup && <div className="field"><label htmlFor="s-pn">Pickup details</label><input id="s-pn" className="input" value={f.pickupNote} onChange={set('pickupNote')} /></div>}
          </fieldset>
          <Err error={save.error} />
          <div><button className="btn btn-primary" disabled={save.busy}>{save.busy ? 'Saving…' : 'Save details'}</button></div>
        </form>
      </Card>
    </div>
  );
}

// ----- Rules editor ----------------------------------------------------------

/** Task list as editable lines ("key | label"); parsed when the field loses focus. */
function TaskLines({ tasks, onChange }) {
  const [text, setText] = useState(() => tasks.map((t) => `${t.key} | ${t.label}`).join('\n'));
  const commit = () => onChange(text.split('\n').map((l) => { const [k, ...rest] = l.split('|'); return { key: (k ?? '').trim(), label: rest.join('|').trim() }; }).filter((t) => t.key || t.label));
  return <textarea className="input textarea" rows={4} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} />;
}

function RulesEditor({ d, reload, isMaster }) {
  const [rules, setRules] = useState(() => structuredClone(d.rules));
  const [note, setNote] = useState('');
  const save = useAction();
  const apply = useAction();
  const check = validateRules(rules);
  const upd = (list, i, patch) => setRules({ ...rules, [list]: rules[list].map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const del = (list, i) => setRules({ ...rules, [list]: rules[list].filter((_, j) => j !== i) });
  const num = (v) => (v === '' ? null : Number(v));
  const older = d.ruleVersions.filter((v) => v.version !== d.challenge.rulesVersion && v.readers > 0).reduce((s, v) => s + v.readers, 0);
  const submit = async () => {
    const r = await save.run(() => api(`/platform/challenges/${d.challenge.id}/rules`, { method: 'PUT', body: { rulesVersion: d.challenge.rulesVersion, rules, note } }), 'New rules version saved');
    if (r) { setNote(''); reload(); }
  };
  const applyAll = async () => {
    if (!confirm(`Move ${older} reader${older === 1 ? '' : 's'} to rules version ${d.challenge.rulesVersion}? Their progress is recalculated. Medals already sent are never taken back.`)) return;
    const r = await apply.run(() => api(`/platform/challenges/${d.challenge.id}/rules/apply`, { method: 'POST', body: { confirm: true } }));
    if (r) { alert(`Moved ${r.moved}. Newly complete: ${r.completed}. No longer complete: ${r.uncompleted}.`); reload(); }
  };
  return (
    <div className="stack-lg">
      <div className="info small">Saving creates a new rules version. Readers keep the version they registered under, so nobody’s finish line moves unless {isMaster ? 'you apply' : 'the master administrator applies'} the new version to everyone.</div>
      <Card title="Measurements" aside={<select className="input" style={{ maxWidth: 220 }} value="" aria-label="Add a measurement" onChange={(e) => { const p = METRIC_PRESETS.find((x) => x.key === e.target.value); if (p) setRules({ ...rules, metrics: [...rules.metrics, { key: rules.metrics.some((m) => m.key === p.key) ? `${p.key}_${rules.metrics.length + 1}` : p.key, label: p.label, type: p.type, unit: p.unit, minPerEntry: p.minPerEntry, maxPerEntry: p.maxPerEntry, maxPerDay: p.maxPerDay, ...(p.type === 'task' ? { tasks: [{ key: 'task1', label: 'First task' }] } : {}) }] }); }}><option value="">Add a measurement…</option>{METRIC_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label} ({p.pillar})</option>)}</select>}>
        <div className="stack">
          {rules.metrics.map((m, i) => (
            <div key={i} className="rules-row">
              <div className="field"><label>Key</label><input className="input" value={m.key} onChange={(e) => upd('metrics', i, { key: e.target.value })} /></div>
              <div className="field"><label>Label</label><input className="input" value={m.label} onChange={(e) => upd('metrics', i, { label: e.target.value })} /></div>
              <div className="field"><label>Type</label><select className="input" value={m.type} onChange={(e) => upd('metrics', i, { type: e.target.value, ...(e.target.value === 'task' && !m.tasks ? { tasks: [{ key: 'task1', label: 'First task' }], unit: 'count' } : {}) })}><option value="quantity">Amount</option><option value="task">Task list</option></select></div>
              {m.type === 'quantity' && <>
                <div className="field"><label>Unit</label><select className="input" value={m.unit} onChange={(e) => upd('metrics', i, { unit: e.target.value })}>{Object.entries(UNITS).map(([k, u]) => <option key={k} value={k}>{u.label}</option>)}</select></div>
                <div className="field"><label>Min per entry</label><input className="input" type="number" value={m.minPerEntry ?? ''} onChange={(e) => upd('metrics', i, { minPerEntry: num(e.target.value) })} /></div>
                <div className="field"><label>Max per entry</label><input className="input" type="number" value={m.maxPerEntry ?? ''} onChange={(e) => upd('metrics', i, { maxPerEntry: num(e.target.value) })} /></div>
                <div className="field"><label>Max per day</label><input className="input" type="number" value={m.maxPerDay ?? ''} onChange={(e) => upd('metrics', i, { maxPerDay: num(e.target.value) })} /></div>
              </>}
              {m.type === 'task' && (
                <div className="field" style={{ gridColumn: '1 / -1' }}>
                  <label>Tasks (one per line: key | label)</label>
                  <TaskLines tasks={m.tasks ?? []} onChange={(tasks) => upd('metrics', i, { tasks })} />
                </div>
              )}
              <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => del('metrics', i)}>Remove</button></div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Goals" aside={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setRules({ ...rules, goals: [...rules.goals, { key: `goal${rules.goals.length + 1}`, label: '', kind: 'sum', metric: rules.metrics[0]?.key ?? '', target: 1 }] })}>Add a goal</button>}>
        <div className="stack">
          <div className="seg" role="group" aria-label="Completion">
            <button type="button" aria-pressed={rules.completion === 'all'} onClick={() => setRules({ ...rules, completion: 'all' })}>Finish needs every goal</button>
            <button type="button" aria-pressed={rules.completion === 'any'} onClick={() => setRules({ ...rules, completion: 'any' })}>Any one goal</button>
          </div>
          {rules.goals.map((g, i) => (
            <div key={i} className="rules-row">
              <div className="field"><label>Key</label><input className="input" value={g.key} onChange={(e) => upd('goals', i, { key: e.target.value })} /></div>
              <div className="field"><label>Label</label><input className="input" value={g.label} onChange={(e) => upd('goals', i, { label: e.target.value })} /></div>
              <div className="field"><label>Counts</label><select className="input" value={g.kind} onChange={(e) => upd('goals', i, { kind: e.target.value })}>{Object.entries(GOAL_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
              <div className="field"><label>Measurement</label><select className="input" value={g.metric} onChange={(e) => upd('goals', i, { metric: e.target.value })}>{rules.metrics.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select></div>
              <div className="field"><label>Target</label><input className="input" type="number" value={g.target ?? ''} onChange={(e) => upd('goals', i, { target: num(e.target.value) })} /></div>
              <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => del('goals', i)}>Remove</button></div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Badges" aside={<button type="button" className="btn btn-secondary btn-sm" onClick={() => setRules({ ...rules, achievements: [...rules.achievements, { key: `badge${rules.achievements.length + 1}`, label: '', description: '', goal: rules.goals[0]?.key, at: 1 }] })}>Add a badge</button>}>
        <div className="stack">
          {rules.achievements.map((a, i) => (
            <div key={i} className="rules-row">
              <div className="field"><label>Key</label><input className="input" value={a.key} onChange={(e) => upd('achievements', i, { key: e.target.value })} /></div>
              <div className="field"><label>Name</label><input className="input" value={a.label} onChange={(e) => upd('achievements', i, { label: e.target.value })} /></div>
              <div className="field"><label>Earned when</label><select className="input" value={a.complete ? '__complete' : a.goal ?? ''} onChange={(e) => upd('achievements', i, e.target.value === '__complete' ? { complete: true, goal: undefined, at: undefined } : { complete: undefined, goal: e.target.value, at: a.at ?? 1 })}>{rules.goals.map((g) => <option key={g.key} value={g.key}>{g.label || g.key} reaches…</option>)}<option value="__complete">The challenge is complete</option></select></div>
              {!a.complete && <div className="field"><label>Value</label><input className="input" type="number" value={a.at ?? ''} onChange={(e) => upd('achievements', i, { at: num(e.target.value) })} /></div>}
              <div className="field" style={{ gridColumn: 'span 2' }}><label>Description</label><input className="input" value={a.description ?? ''} onChange={(e) => upd('achievements', i, { description: e.target.value })} /></div>
              <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => del('achievements', i)}>Remove</button></div>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Logging">
        <div className="rules-row" style={{ border: 0, padding: 0 }}>
          <div className="field"><label htmlFor="lg-back">Days back an entry can be dated</label><input id="lg-back" className="input" type="number" value={rules.logging.backdateDays} onChange={(e) => setRules({ ...rules, logging: { ...rules.logging, backdateDays: num(e.target.value) } })} /></div>
          <div className="field"><label htmlFor="lg-note">Note label</label><input id="lg-note" className="input" value={rules.logging.noteLabel} onChange={(e) => setRules({ ...rules, logging: { ...rules.logging, noteLabel: e.target.value } })} /></div>
          <div className="field"><label htmlFor="lg-max">Note length (0 hides it)</label><input id="lg-max" className="input" type="number" value={rules.logging.noteMax} onChange={(e) => setRules({ ...rules, logging: { ...rules.logging, noteMax: num(e.target.value) } })} /></div>
        </div>
      </Card>
      <Card title="Save">
        <div className="stack">
          {check.ok ? <p style={{ margin: 0 }}>Finishing takes: <strong>{describeRules(check.rules)}</strong>.</p> : <ul className="bullets small" style={{ color: 'var(--bad)' }}>{check.errors.slice(0, 6).map((e) => <li key={e}>{e}</li>)}</ul>}
          <div className="field"><label htmlFor="r-note">What changed (kept with the version)</label><input id="r-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <Err error={save.error} />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={save.busy || !check.ok || d.challenge.status === 'archived'} onClick={submit}>{save.busy ? 'Saving…' : `Save as version ${d.challenge.rulesVersion + 1}`}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setRules(structuredClone(d.rules))}>Undo changes</button>
          </div>
        </div>
      </Card>
      <Card title="Versions">
        <div className="stack">
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th>Version</th><th>Note</th><th>Saved</th><th className="r">Readers on it</th></tr></thead>
              <tbody>{d.ruleVersions.map((v) => <tr key={v.version}><td>{v.version}{v.version === d.challenge.rulesVersion ? ' (current)' : ''}</td><td>{v.note || ''}</td><td>{formatDate(v.createdAt)}</td><td className="r">{v.readers}</td></tr>)}</tbody>
            </table>
          </div>
          {isMaster && older > 0 && <div><button type="button" className="btn btn-secondary btn-sm" disabled={apply.busy} onClick={applyAll}>Apply version {d.challenge.rulesVersion} to {older} reader{older === 1 ? '' : 's'} on older versions</button></div>}
          <Err error={apply.error} />
        </div>
      </Card>
    </div>
  );
}

// ----- Options (packages) and codes ------------------------------------------

function PackageForm({ challengeId, onSaved }) {
  const [f, setF] = useState({ kind: 'individual', name: '', price: '', seats: '', includesMedal: false, description: '' });
  const { busy, error, run } = useAction();
  const submit = async (e) => {
    e.preventDefault();
    const body = { kind: f.kind, name: f.name, priceCents: dollarsToCents(f.price) ?? 0, seats: f.kind === 'individual' ? 1 : Number(f.seats), includesMedal: f.includesMedal, description: f.description };
    if (await run(() => api(`/platform/challenges/${challengeId}/packages`, { method: 'POST', body }), 'Option added')) { setF({ ...f, name: '', price: '', seats: '', description: '' }); onSaved(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="rules-row">
        <div className="field"><label htmlFor="pk-kind">Type</label><select id="pk-kind" className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="individual">Individual (price per reader)</option><option value="family">Family (flat price)</option><option value="organization">Organization seat block</option></select></div>
        <div className="field"><label htmlFor="pk-name">Name</label><input id="pk-name" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="pk-price">Price ($, 0 for free)</label><input id="pk-price" className="input" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></div>
        {f.kind !== 'individual' && <div className="field"><label htmlFor="pk-seats">{f.kind === 'family' ? 'Readers covered' : 'Seats'}</label><input id="pk-seats" className="input" type="number" value={f.seats} onChange={(e) => setF({ ...f, seats: e.target.value })} /></div>}
        <label className="check-row"><input type="checkbox" checked={f.includesMedal} onChange={(e) => setF({ ...f, includesMedal: e.target.checked })} />Includes finisher medal</label>
      </div>
      <div className="field"><label htmlFor="pk-desc">Description (optional)</label><input id="pk-desc" className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      <Err error={error} />
      <div><button className="btn btn-primary btn-sm" disabled={busy || !f.name || f.price === ''}>Add option</button></div>
    </form>
  );
}

function CodeForm({ d, onSaved }) {
  const [f, setF] = useState({ kind: 'percent', code: '', percentOff: '', amountOff: '', funding: 'sponsor', funderName: '', maxUses: '', funded: '', packageId: '', expiresAt: '' });
  const { busy, error, run } = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    const body = {
      code: f.code, kind: f.kind, packageId: f.packageId || undefined, maxUses: f.maxUses === '' ? null : Number(f.maxUses), expiresAt: f.expiresAt ? new Date(f.expiresAt).toISOString() : null,
      ...(f.kind === 'percent' ? { percentOff: Number(f.percentOff) } : {}),
      ...(f.kind === 'amount' ? { amountOffCents: dollarsToCents(f.amountOff) } : {}),
      ...(f.kind === 'seat' ? { funding: f.funding, funderName: f.funderName, fundedAmountCents: dollarsToCents(f.funded) } : {}),
    };
    if (await run(() => api(`/platform/challenges/${d.challenge.id}/codes`, { method: 'POST', body }), 'Code created')) { setF({ ...f, code: '', funderName: '', maxUses: '', funded: '' }); onSaved(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <div className="rules-row">
        <div className="field"><label htmlFor="cd-kind">Kind</label><select id="cd-kind" className="input" value={f.kind} onChange={set('kind')}><option value="percent">Percent off</option><option value="amount">Amount off</option><option value="seat">Funded seats (organization or sponsor)</option></select></div>
        <div className="field"><label htmlFor="cd-code">Code (blank to generate)</label><input id="cd-code" className="input" style={{ textTransform: 'uppercase' }} value={f.code} onChange={set('code')} /></div>
        {f.kind === 'percent' && <div className="field"><label htmlFor="cd-pct">Percent off</label><input id="cd-pct" className="input" type="number" value={f.percentOff} onChange={set('percentOff')} /></div>}
        {f.kind === 'amount' && <div className="field"><label htmlFor="cd-amt">Amount off ($)</label><input id="cd-amt" className="input" inputMode="decimal" value={f.amountOff} onChange={set('amountOff')} /></div>}
        {f.kind === 'seat' && <>
          <div className="field"><label htmlFor="cd-fund">Funded by</label><select id="cd-fund" className="input" value={f.funding} onChange={set('funding')}><option value="sponsor">Sponsor</option><option value="organization">Organization</option></select></div>
          <div className="field"><label htmlFor="cd-fn">Name</label><input id="cd-fn" className="input" value={f.funderName} onChange={set('funderName')} /></div>
          <div className="field"><label htmlFor="cd-fa">Committed amount ($, invoiced separately)</label><input id="cd-fa" className="input" inputMode="decimal" value={f.funded} onChange={set('funded')} /></div>
        </>}
        <div className="field"><label htmlFor="cd-max">{f.kind === 'seat' ? 'Seats' : 'Uses (blank: unlimited)'}</label><input id="cd-max" className="input" type="number" value={f.maxUses} onChange={set('maxUses')} /></div>
        <div className="field"><label htmlFor="cd-pkg">Only for option</label><select id="cd-pkg" className="input" value={f.packageId} onChange={set('packageId')}><option value="">Any option</option>{d.packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        <div className="field"><label htmlFor="cd-exp">Expires (optional)</label><input id="cd-exp" className="input" type="datetime-local" value={f.expiresAt} onChange={set('expiresAt')} /></div>
      </div>
      <Err error={error} />
      <div><button className="btn btn-primary btn-sm" disabled={busy}>Create code</button></div>
    </form>
  );
}

function Options({ d, reload }) {
  const act = useAction();
  const toggle = (p) => act.run(() => api(`/platform/challenges/${d.challenge.id}/packages/${p.id}`, { method: 'PATCH', body: { active: !p.active } }), p.active ? 'Option turned off' : 'Option turned on').then((r) => r && reload());
  const toggleCode = (k) => act.run(() => api(`/platform/challenges/${d.challenge.id}/codes/${k.id}`, { method: 'PATCH', body: { active: !k.active } }), k.active ? 'Code turned off' : 'Code turned on').then((r) => r && reload());
  return (
    <div className="stack-lg">
      <Card title="Registration options">
        <div className="stack">
          {d.packages.length === 0 ? <p className="empty" style={{ margin: 0 }}>No options yet. Add at least one before opening registration.</p> : (
            <div className="table-wrap">
              <table className="t">
                <thead><tr><th>Option</th><th>Type</th><th className="r">Price</th><th className="r">Readers</th><th>Medal</th><th /></tr></thead>
                <tbody>{d.packages.map((p) => (
                  <tr key={p.id} style={p.active ? {} : { opacity: 0.55 }}>
                    <td>{p.name}{p.description && <div className="small muted">{p.description}</div>}</td>
                    <td>{{ individual: 'Individual', family: 'Family', organization: 'Organization seats' }[p.kind]}</td>
                    <td className="r">{p.priceCents ? money(p.priceCents) : 'Free'}{p.kind === 'individual' && p.priceCents ? ' each' : ''}</td>
                    <td className="r">{p.kind === 'individual' ? 1 : p.seats}</td>
                    <td>{p.includesMedal ? 'Yes' : 'No'}</td>
                    <td className="r"><button type="button" className="btn btn-ghost btn-sm" disabled={act.busy} onClick={() => toggle(p)}>{p.active ? 'Turn off' : 'Turn on'}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <PackageForm challengeId={d.challenge.id} onSaved={reload} />
        </div>
      </Card>
      <Card title="Promo and seat codes">
        <div className="stack">
          <p className="small muted" style={{ margin: 0 }}>Seat codes cover one reader per seat. Organizations that buy a seat block online get their own code by email. Sponsor commitments show in reports as committed, never as collected revenue.</p>
          {d.codes.length > 0 && (
            <div className="table-wrap">
              <table className="t">
                <thead><tr><th>Code</th><th>Gives</th><th className="r">Used</th><th>Expires</th><th /></tr></thead>
                <tbody>{d.codes.map((k) => (
                  <tr key={k.id} style={k.active ? {} : { opacity: 0.55 }}>
                    <td><code>{k.code}</code></td>
                    <td>{k.kind === 'percent' ? `${k.percentOff}% off` : k.kind === 'amount' ? `${money(k.amountOffCents)} off` : `Seats funded by ${k.funderName}${k.fundedAmountCents ? ` (${money(k.fundedAmountCents)})` : ''}`}</td>
                    <td className="r">{k.uses}{k.maxUses != null ? ` / ${k.maxUses}` : ''}</td>
                    <td>{k.expiresAt ? formatDate(k.expiresAt) : '—'}</td>
                    <td className="r"><button type="button" className="btn btn-ghost btn-sm" disabled={act.busy} onClick={() => toggleCode(k)}>{k.active ? 'Turn off' : 'Turn on'}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <CodeForm d={d} onSaved={reload} />
          <Err error={act.error} />
        </div>
      </Card>
    </div>
  );
}

// ----- Medals: inventory and fulfillment -------------------------------------

function Medals({ d, reload }) {
  const inv = d.inventory[0];
  const [f, setF] = useState({ total: String(inv?.quantityTotal ?? 0), threshold: String(inv?.lowStockThreshold ?? 0), reason: '' });
  const [status, setStatus] = useState('allocated');
  const [rows, setRows] = useState(null);
  const save = useAction();
  const act = useAction();
  const loadRows = useCallback(() => api(`/platform/challenges/${d.challenge.id}/fulfillment${status ? `?status=${status}` : ''}`).then((r) => setRows(r.fulfillment)).catch(() => setRows([])), [d.challenge.id, status]);
  useEffect(() => { loadRows(); }, [loadRows]);
  const submit = async (e) => {
    e.preventDefault();
    const r = await save.run(() => api(`/platform/challenges/${d.challenge.id}/inventory`, { method: 'PUT', body: { quantityTotal: Number(f.total), lowStockThreshold: Number(f.threshold), reason: f.reason } }));
    if (r) { setF({ ...f, reason: '' }); reload(); loadRows(); }
  };
  const move = async (row, to) => {
    let tracking;
    let carrier;
    if (to === 'shipped') {
      carrier = prompt('Carrier (optional)', 'USPS') ?? undefined;
      tracking = prompt('Tracking number (optional)') ?? undefined;
    }
    if (await act.run(() => api(`/platform/challenges/${d.challenge.id}/fulfillment/${row.id}`, { method: 'PATCH', body: { status: to, tracking, carrier } }), `Marked ${FUL_LABEL[to].toLowerCase()}`)) { loadRows(); reload(); }
  };
  return (
    <div className="stack-lg">
      <Card title="Medal inventory">
        <div className="stack">
          <div className="grid-stats">
            <Stat label="On hand (total)" value={inv.quantityTotal} />
            <Stat label="Set aside for finishers" value={inv.quantityAllocated} />
            <Stat label="Available" value={inv.available} sub={inv.low ? 'Low stock' : undefined} />
          </div>
          <form className="rules-row" style={{ border: 0, padding: 0 }} onSubmit={submit}>
            <div className="field"><label htmlFor="iv-t">Total medals received</label><input id="iv-t" className="input" type="number" min={inv.quantityAllocated} value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></div>
            <div className="field"><label htmlFor="iv-th">Warn at</label><input id="iv-th" className="input" type="number" value={f.threshold} onChange={(e) => setF({ ...f, threshold: e.target.value })} /></div>
            <div className="field" style={{ gridColumn: 'span 2' }}><label htmlFor="iv-r">Reason</label><input id="iv-r" className="input" placeholder="Shipment received, count corrected…" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></div>
            <div><button className="btn btn-primary btn-sm" disabled={save.busy || !f.reason}>Update count</button></div>
          </form>
          <Err error={save.error} />
          {d.inventoryLog.length > 0 && <details><summary className="small">Count history</summary><ul className="list-plain small" style={{ marginTop: 8 }}>{d.inventoryLog.map((l, i) => <li key={i}>{formatDate(l.createdAt)}: {l.delta >= 0 ? '+' : ''}{l.delta} → {l.quantityTotal}. {l.reason}</li>)}</ul></details>}
        </div>
      </Card>
      <Card title="Fulfillment" aside={<a className="btn btn-ghost btn-sm" href={`/api/platform/challenges/${d.challenge.id}/fulfillment.csv${status ? `?status=${status}` : ''}`}>Export CSV</a>}>
        <div className="stack">
          <div className="subtabs" role="group" aria-label="Filter by status">
            {[['allocated', 'Ready to send'], ['waiting_stock', 'Waiting for stock'], ['shipped', 'Shipped'], ['', 'All']].map(([k, l]) => <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}>{l}</button>)}
          </div>
          <p className="small muted" style={{ margin: 0 }}>Shows names and addresses for shipping. Every view and export is recorded in the activity log.</p>
          {!rows ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="empty" style={{ margin: 0 }}>Nothing here.</p> : (
            <div className="table-wrap">
              <table className="t">
                <thead><tr><th>Reader</th><th>Send to</th><th>Method</th><th>Status</th><th /></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.reader}</td>
                    <td>{r.recipient}<div className="small muted" style={{ whiteSpace: 'pre-line' }}>{r.address || r.email}</div></td>
                    <td>{r.method === 'ship' ? 'Mail' : 'Pickup'}</td>
                    <td>{FUL_LABEL[r.status]}{r.tracking && <div className="small muted">{r.carrier} {r.tracking}</div>}</td>
                    <td className="r">
                      {r.status === 'allocated' && r.method === 'ship' && <button type="button" className="btn btn-secondary btn-sm" disabled={act.busy} onClick={() => move(r, 'shipped')}>Mark shipped</button>}
                      {r.status === 'allocated' && r.method === 'pickup' && <button type="button" className="btn btn-secondary btn-sm" disabled={act.busy} onClick={() => move(r, 'picked_up')}>Mark picked up</button>}
                      {r.status === 'shipped' && <button type="button" className="btn btn-secondary btn-sm" disabled={act.busy} onClick={() => move(r, 'delivered')}>Mark delivered</button>}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <Err error={act.error} />
        </div>
      </Card>
    </div>
  );
}

// ----- Readers -----------------------------------------------------------------

function Readers({ d }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);
  const [acts, setActs] = useState(null);
  const act = useAction();
  const search = useCallback((e) => {
    e?.preventDefault();
    api(`/platform/challenges/${d.challenge.id}/participants?q=${encodeURIComponent(q)}`).then((r) => setRows(r.participants)).catch(() => setRows([]));
  }, [d.challenge.id, q]);
  const show = async (p) => {
    setOpen(p);
    setActs(null);
    setActs((await api(`/platform/challenges/${d.challenge.id}/participants/${p.id}/activities`)).activities);
  };
  const voidIt = async (a) => {
    const reason = prompt('Why is this entry being removed? (kept in the record)');
    if (!reason) return;
    if (await act.run(() => api(`/platform/challenges/${d.challenge.id}/activities/${a.id}/void`, { method: 'POST', body: { reason } }), 'Entry removed')) show(open);
  };
  return (
    <div className="stack-lg">
      <form className="row" style={{ gap: 8 }} onSubmit={search}>
        <input className="input" aria-label="Search by email, last name or reader" placeholder="Email, guardian last name or reader" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-secondary">Search</button>
      </form>
      <p className="small muted" style={{ margin: 0 }}>Reader lists include guardian contact details, so they load only when you search. Every view is recorded in the activity log. Readers can’t be messaged from EventOS.</p>
      {rows && (rows.length === 0 ? <p className="empty">No readers found.</p> : (
        <div className="table-wrap">
          <table className="t">
            <thead><tr><th>Reader</th><th>Age</th><th>Guardian</th><th className="r">Logged</th><th>Status</th><th /></tr></thead>
            <tbody>{rows.map((p) => (
              <tr key={p.id}>
                <td>{p.reader}</td><td>{BAND[p.ageBand]}</td><td>{p.guardian}<div className="small muted">{p.email}</div></td>
                <td className="r">{p.total} · {p.entries} entries</td>
                <td><span className={`pill ${p.status === 'completed' ? 'good' : 'neutral'}`}>{p.status === 'completed' ? 'Complete' : 'Active'}</span> <span className="small muted">v{p.rulesVersion}</span></td>
                <td className="r"><button type="button" className="btn btn-ghost btn-sm" onClick={() => show(p)}>Entries</button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      {open && (
        <Card title={`${open.reader}: entries`} aside={<button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(null)}>Close</button>}>
          {!acts ? <p className="muted">Loading…</p> : acts.length === 0 ? <p className="empty" style={{ margin: 0 }}>No entries.</p> : (
            <div className="table-wrap">
              <table className="t">
                <thead><tr><th>Date</th><th>Measurement</th><th className="r">Amount</th><th>Note</th><th /></tr></thead>
                <tbody>{acts.map((a) => (
                  <tr key={a.id} style={a.voidedAt ? { opacity: 0.5, textDecoration: 'line-through' } : {}}>
                    <td>{formatDate(a.date)}</td><td>{a.metric}{a.taskKey ? `: ${a.taskKey}` : ''}</td><td className="r">{a.quantity}</td>
                    <td>{a.note}{a.voidedAt && <div className="small" style={{ textDecoration: 'none' }}>Removed: {a.voidReason}</div>}</td>
                    <td className="r">{!a.voidedAt && <button type="button" className="btn btn-ghost btn-sm" disabled={act.busy} onClick={() => voidIt(a)}>Remove</button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <Err error={act.error} />
        </Card>
      )}
    </div>
  );
}

// ----- Reports -------------------------------------------------------------------

function Report({ d }) {
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api(`/platform/challenges/${d.challenge.id}/report`).then(setR).catch((e) => setError(e.message)); }, [d.challenge.id]);
  if (error) return <p className="muted">{error}</p>;
  if (!r) return <p className="muted">Loading…</p>;
  const label = (k) => r.metrics.find((m) => m.key === k)?.label ?? k;
  const unit = (k) => UNITS[r.metrics.find((m) => m.key === k)?.unit]?.label ?? '';
  return (
    <div className="stack-lg">
      <p className="small muted" style={{ margin: 0 }}>Totals only: no names or contact details. Generated {new Date(r.generatedAt).toLocaleString()}.</p>
      <Card title="Registration revenue">
        <div className="stack">
          <div className="grid-stats">
            <Stat label="Collected (Stripe)" value={money(r.revenue.collectedCents)} sub={`${r.revenue.paidOrders} paid orders`} />
            <Stat label="Organization seat sales" value={money(r.revenue.organizationSeatSalesCents)} />
            <Stat label="Sponsor commitments" value={money(r.revenue.sponsorCommittedCents)} sub="Invoiced separately, not collected here" />
            <Stat label="Discounts given" value={money(r.revenue.discountsCents)} />
          </div>
          <p className="small muted" style={{ margin: 0 }}>{r.revenue.freeOrders} free and {r.revenue.sponsoredOrders} sponsored registrations · {r.revenue.pendingOrders} waiting for payment · {r.revenue.abandonedOrders} not completed.</p>
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th>Option</th><th className="r">Orders</th><th className="r">Readers</th><th className="r">Collected</th></tr></thead>
              <tbody>{r.revenue.byPackage.map((p) => <tr key={p.id}><td>{p.name}</td><td className="r">{p.orders}</td><td className="r">{p.readers}</td><td className="r">{money(p.collectedCents)}</td></tr>)}</tbody>
            </table>
          </div>
          {r.revenue.discountCodes.length > 0 && <p className="small" style={{ margin: 0 }}>Codes: {r.revenue.discountCodes.map((c) => `${c.code} used ${c.uses}× (${money(c.discountCents)} off)`).join(' · ')}</p>}
        </div>
      </Card>
      <Card title="Participation">
        <div className="stack">
          <div className="grid-stats">
            <Stat label="Readers" value={r.participation.readers} sub={`${r.participation.households} households`} />
            <Stat label="Under 13" value={r.participation.ageBands.under_13} />
            <Stat label="13 to 17" value={r.participation.ageBands['13_17']} />
            <Stat label="18+" value={r.participation.ageBands.adult} />
          </div>
          {r.participation.activity.map((a) => (
            <div key={a.metric} className="grid-stats">
              <Stat label={`${label(a.metric)} total`} value={`${a.total.toLocaleString()} ${unit(a.metric)}`} sub={`${a.entries} entries`} />
              <Stat label="Readers logging" value={a.activeReaders} sub={`${r.participation.notStarted} not started`} />
              <Stat label="Average per active reader" value={`${a.averagePerActiveReader} ${unit(a.metric)}`} />
            </div>
          ))}
          {r.participation.weekly.length > 0 && (
            <div className="table-wrap">
              <table className="t">
                <thead><tr><th>Week of</th><th>Measurement</th><th className="r">Total</th><th className="r">Entries</th></tr></thead>
                <tbody>{r.participation.weekly.map((w) => <tr key={`${w.week}${w.metric}`}><td>{formatDate(w.week)}</td><td>{label(w.metric)}</td><td className="r">{w.total.toLocaleString()}</td><td className="r">{w.entries}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
      <Card title="Completion">
        <div className="stack">
          <div className="grid-stats">
            <Stat label="Completed" value={r.completion.completed} />
            <Stat label="Completion rate" value={`${r.completion.rate}%`} />
          </div>
          <p className="small" style={{ margin: 0 }}>{r.completion.byAgeBand.map((b) => `${BAND[b.band]}: ${b.completed} of ${b.readers}`).join(' · ')}</p>
        </div>
      </Card>
      <Card title="Organizations and sponsors">
        {r.organizations.length === 0 ? <p className="empty" style={{ margin: 0 }}>No seat codes yet.</p> : (
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th>Name</th><th>Funding</th><th className="r">Seats used</th><th className="r">Readers</th><th className="r">Completed</th><th className="r">Committed</th></tr></thead>
              <tbody>{r.organizations.map((o) => <tr key={o.code}><td>{o.name}<div className="small muted"><code>{o.code}</code></div></td><td>{o.funding === 'sponsor' ? 'Sponsor' : 'Organization'}</td><td className="r">{o.seatsUsed} / {o.seats}</td><td className="r">{o.readers}</td><td className="r">{o.completed}</td><td className="r">{o.committedCents != null ? money(o.committedCents) : '—'}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Fulfillment">
        <div className="stack">
          {r.fulfillment.inventory && <div className="grid-stats">
            <Stat label="Medals on hand" value={r.fulfillment.inventory.total} />
            <Stat label="Set aside" value={r.fulfillment.inventory.allocated} />
            <Stat label="Available" value={r.fulfillment.inventory.available} sub={r.fulfillment.inventory.lowStock ? 'Low stock' : undefined} />
            <Stat label="Readers with a medal option" value={r.fulfillment.readersWithMedal} />
          </div>}
          <p className="small" style={{ margin: 0 }}>{r.fulfillment.byStatus.length ? r.fulfillment.byStatus.map((f) => `${FUL_LABEL[f.status]} (${f.method === 'ship' ? 'mail' : 'pickup'}): ${f.count}`).join(' · ') : 'No medals earned yet.'}</p>
        </div>
      </Card>
      <Card title="Marketing consent and HubSpot">
        <p className="small" style={{ margin: 0 }}>{r.marketing.consented} of {r.marketing.households} registered households opted in to marketing. HubSpot queue: {Object.entries(r.marketing.hubspot).map(([k, v]) => `${k} ${v}`).join(' · ') || 'empty'}. Only the adult who registered is sent, and only after they confirm their email.</p>
      </Card>
    </div>
  );
}
