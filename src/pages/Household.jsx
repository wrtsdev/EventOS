// Household reading dashboard (/my): the parent, guardian or adult reader signs
// in with an emailed link, logs reading for each reader and follows progress,
// badges and medal status. No public profiles and no messaging.
// Proprietary and confidential. © We Run These Streetz LLC.

import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { BrandLockup } from '../components/Brand.jsx';
import { Ring, formatDate } from '../components/ui.jsx';

const UNIT = { minutes: 'minutes', hours: 'hours', pages: 'pages', books: 'books', miles: 'miles', km: 'km', sessions: 'sessions', count: 'times', days: 'days', tasks: 'tasks' };
const MEDAL = {
  not_yet_earned: ['Earn it by finishing', 'neutral'], waiting_stock: ['Earned · waiting for medal stock', 'warn'], allocated: ['Earned · being prepared', 'good'],
  shipped: ['Shipped', 'good'], delivered: ['Delivered', 'good'], picked_up: ['Picked up', 'good'], canceled: ['Canceled', 'neutral'],
};
const money = (c) => (c ? `$${(c / 100).toFixed(2)}` : '$0');
const fmt = (n) => (Number.isInteger(n) ? n : Math.round(n * 100) / 100);

function SignIn({ notice }) {
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      setMsg((await api('/household/login', { method: 'POST', body: { email } })).message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card stack" onSubmit={submit} style={{ maxWidth: 480 }}>
      <h1 className="display" style={{ fontSize: 30 }}>Your reading dashboard</h1>
      <p className="muted" style={{ margin: 0 }}>Enter the email you registered with. We’ll send a sign-in link (no password needed).</p>
      {notice && <div className="warn-box small" role="alert">{notice}</div>}
      <div className="field"><label htmlFor="hh-email">Email</label><input id="hh-email" className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
      {msg ? <div className="info small" role="status">{msg}</div> : <button className="btn btn-primary" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Email me a sign-in link'}</button>}
      {error && <div className="warn-box small" role="alert">{error}</div>}
      <p className="small muted" style={{ margin: 0 }}>Staff and organizers sign in at <a href="/">EventOS</a>.</p>
    </form>
  );
}

function LogForm({ reader, today, onLogged }) {
  const metrics = reader.rules.metrics;
  const [metric, setMetric] = useState(metrics[0]?.key ?? '');
  const m = metrics.find((x) => x.key === metric);
  const [quantity, setQuantity] = useState('');
  const [taskKey, setTaskKey] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const min = new Date(Date.parse(today) - reader.rules.logging.backdateDays * 86400000).toISOString().slice(0, 10);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api('/household/activities', { method: 'POST', body: { participantId: reader.id, metric, quantity: Number(quantity), taskKey, date, note } });
      setQuantity('');
      setNote('');
      setTaskKey('');
      setDate(today);
      onLogged(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const doneTasks = new Set(reader.activities.filter((a) => a.taskKey).map((a) => a.taskKey));
  return (
    <form className="stack" onSubmit={submit} noValidate style={{ gap: 10 }} aria-label={`Log for ${reader.displayName}`}>
      <div className="grid-2">
        {metrics.length > 1 && (
          <div className="field"><label htmlFor={`m-${reader.id}`}>What</label><select id={`m-${reader.id}`} className="input" value={metric} onChange={(e) => setMetric(e.target.value)}>{metrics.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></div>
        )}
        {m?.type === 'task' ? (
          <div className="field"><label htmlFor={`t-${reader.id}`}>Task</label><select id={`t-${reader.id}`} className="input" value={taskKey} onChange={(e) => setTaskKey(e.target.value)}><option value="">Choose</option>{m.tasks.filter((t) => !doneTasks.has(t.key)).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select></div>
        ) : (
          <div className="field"><label htmlFor={`q-${reader.id}`}>{m?.label ?? 'Amount'} ({UNIT[m?.unit] ?? m?.unit})</label><input id={`q-${reader.id}`} className="input" type="number" inputMode="decimal" min={m?.minPerEntry ?? 0} max={m?.maxPerEntry} step="any" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
        )}
        <div className="field"><label htmlFor={`d-${reader.id}`}>Date</label><input id={`d-${reader.id}`} className="input" type="date" min={min} max={reader.rules.logging.allowFuture ? undefined : today} value={date} onChange={(e) => setDate(e.target.value)} /></div>
      </div>
      {reader.rules.logging.noteMax > 0 && <div className="field"><label htmlFor={`n-${reader.id}`}>{reader.rules.logging.noteLabel}</label><input id={`n-${reader.id}`} className="input" maxLength={reader.rules.logging.noteMax} value={note} onChange={(e) => setNote(e.target.value)} /></div>}
      {error && <div className="warn-box small" role="alert">{error}</div>}
      <div><button className="btn btn-primary" disabled={busy || (m?.type === 'task' ? !taskKey : !quantity)}>{busy ? 'Saving…' : 'Log it'}</button></div>
    </form>
  );
}

function ReaderCard({ reader, challenge, reload, announce }) {
  const [showAll, setShowAll] = useState(false);
  const p = reader.progress;
  const remove = async (id) => {
    try {
      await api(`/household/activities/${id}`, { method: 'DELETE' });
      announce('Entry removed.');
      reload();
    } catch (e) {
      announce(e.message);
    }
  };
  const onLogged = (r) => {
    const names = r.earned.map((k) => reader.achievements.find((a) => a.key === k)?.label).filter(Boolean);
    announce(r.completedNow ? `${reader.displayName} finished the challenge! 🎉` : names.length ? `Badge earned: ${names.join(', ')}` : 'Logged.');
    reload();
  };
  const acts = showAll ? reader.activities : reader.activities.slice(0, 5);
  const medal = reader.medal && MEDAL[reader.medal.status];
  return (
    <section className="card stack" aria-labelledby={`r-${reader.id}`}>
      <div className="row" style={{ gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
        <Ring value={p.percent} size={104} label={`${p.percent}%`} caption={p.complete ? 'Complete' : 'Progress'} tone={p.complete ? 'good' : undefined} />
        <div className="stack" style={{ gap: 6, flex: 1, minWidth: 200 }}>
          <h2 id={`r-${reader.id}`} className="display" style={{ fontSize: 28, margin: 0 }}>{reader.displayName}</h2>
          {p.goals.map((g) => (
            <div key={g.key} className="stack" style={{ gap: 4 }}>
              <div className="row small" style={{ justifyContent: 'space-between' }}><span>{g.label}</span><strong>{fmt(g.current)} / {fmt(g.target)} {UNIT[g.unit] ?? g.unit}</strong></div>
              <div className="progress" role="progressbar" aria-label={g.label} aria-valuemin={0} aria-valuemax={g.target} aria-valuenow={g.current}><span style={{ width: `${g.percent}%`, background: g.met ? 'var(--good)' : undefined }} /></div>
            </div>
          ))}
          {medal && <div><span className={`pill ${medal[1]}`}>Medal: {medal[0]}</span>{reader.medal.tracking && <span className="small muted"> {reader.medal.carrier} {reader.medal.tracking}</span>}</div>}
        </div>
      </div>

      {challenge.loggingOpen && <LogForm reader={reader} today={challenge.today} onLogged={onLogged} />}

      <div className="stack" style={{ gap: 8 }}>
        <h3 className="small" style={{ margin: 0, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Badges</h3>
        <ul className="stamps" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {reader.achievements.map((a) => (
            <li key={a.key} className="stamp" style={a.earned ? {} : { opacity: 0.35, borderColor: 'var(--line)', color: 'var(--muted)' }} title={a.description}>
              <span><b>{a.label}</b><small>{a.earned ? `Earned ${formatDate(a.earnedAt)}` : 'Not yet'}</small></span>
            </li>
          ))}
        </ul>
      </div>

      <div className="stack" style={{ gap: 8 }}>
        <h3 className="small" style={{ margin: 0, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Session history</h3>
        {reader.activities.length === 0 ? <p className="empty" style={{ margin: 0 }}>No sessions yet. Log the first one above.</p> : (
          <div className="table-wrap">
            <table className="t">
              <thead><tr><th>Date</th><th>{reader.rules.metrics.length > 1 ? 'What' : reader.rules.metrics[0]?.label}</th><th>{reader.rules.logging.noteLabel.replace(' (optional)', '')}</th><th><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {acts.map((a) => {
                  const m = reader.rules.metrics.find((x) => x.key === a.metric);
                  return (
                    <tr key={a.id}>
                      <td>{formatDate(a.date)}</td>
                      <td>{m?.type === 'task' ? m.tasks.find((t) => t.key === a.taskKey)?.label : `${fmt(a.quantity)} ${UNIT[m?.unit] ?? ''}`}</td>
                      <td>{a.note || ''}</td>
                      <td className="r">{challenge.loggingOpen && <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(a.id)} aria-label={`Remove entry from ${formatDate(a.date)}`}>Remove</button>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {reader.activities.length > 5 && <div><button type="button" className="link-btn small" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${reader.activities.length}`}</button></div>}
      </div>
    </section>
  );
}

function Profile({ data, reload, announce }) {
  const [ship, setShip] = useState(data.household.shipping);
  const [busy, setBusy] = useState(false);
  const save = async (body, msg) => {
    setBusy(true);
    try {
      await api('/household/profile', { method: 'PATCH', body });
      announce(msg);
      reload();
    } catch (e) {
      announce(e.message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k) => (e) => setShip((x) => ({ ...x, [k]: e.target.value }));
  return (
    <section className="card stack" aria-labelledby="acct">
      <h2 id="acct" className="display" style={{ fontSize: 24, margin: 0 }}>Account</h2>
      <p className="small muted" style={{ margin: 0 }}>{data.household.firstName} {data.household.lastName} · {data.household.email}</p>
      <form className="stack" style={{ gap: 10 }} onSubmit={(e) => { e.preventDefault(); save({ shipping: ship }, 'Address saved.'); }}>
        <h3 className="small" style={{ margin: 0, fontWeight: 700 }}>Medal mailing address</h3>
        <div className="field"><label htmlFor="p-1">Street address</label><input id="p-1" className="input" autoComplete="address-line1" value={ship.line1} onChange={set('line1')} /></div>
        <div className="field"><label htmlFor="p-2">Apartment, suite (optional)</label><input id="p-2" className="input" autoComplete="address-line2" value={ship.line2} onChange={set('line2')} /></div>
        <div className="grid-2">
          <div className="field"><label htmlFor="p-c">City</label><input id="p-c" className="input" autoComplete="address-level2" value={ship.city} onChange={set('city')} /></div>
          <div className="row" style={{ gap: 8 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="p-s">State</label><input id="p-s" className="input" autoComplete="address-level1" value={ship.state} onChange={set('state')} /></div>
            <div className="field" style={{ flex: 1 }}><label htmlFor="p-p">ZIP</label><input id="p-p" className="input" autoComplete="postal-code" value={ship.postal} onChange={set('postal')} /></div>
          </div>
        </div>
        <div><button className="btn btn-secondary btn-sm" disabled={busy}>Save address</button></div>
      </form>
      <label className="check-row">
        <input type="checkbox" checked={data.household.marketingConsent} disabled={busy} onChange={(e) => save({ marketingConsent: e.target.checked }, e.target.checked ? 'You’ll get emails about future programs.' : 'You won’t get marketing emails. We’ve told our email system too.')} />
        <span>Email me about future We Run These Streetz programs and events. You can change this anytime.</span>
      </label>
      {data.orders.length > 0 && (
        <div className="table-wrap">
          <table className="t">
            <thead><tr><th>Order</th><th>Status</th><th className="r">Total</th></tr></thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.package}{o.seatCode && <div className="small">Seat code <code>{o.seatCode.code}</code> · {o.seatCode.used} of {o.seatCode.seats} seats used</div>}<div className="small muted">{formatDate(o.createdAt)}</div></td>
                  <td><span className={`pill ${['paid', 'free', 'sponsored'].includes(o.status) ? 'good' : o.status === 'pending' ? 'warn' : 'neutral'}`}>{{ paid: 'Paid', free: 'Free', sponsored: 'Sponsored', pending: 'Awaiting payment', failed: 'Not completed', canceled: 'Canceled', refunded: 'Refunded' }[o.status] ?? o.status}</span></td>
                  <td className="r">{money(o.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <a className="btn btn-ghost btn-sm" href="/api/household/export" download>Download my data</a>
        <button type="button" className="btn btn-ghost btn-sm" onClick={async () => { await api('/household/logout', { method: 'POST', body: {} }); location.assign('/my'); }}>Sign out</button>
      </div>
    </section>
  );
}

export default function Household() {
  const [data, setData] = useState(undefined); // undefined loading, null signed out
  const [notice, setNotice] = useState('');
  const [live, setLive] = useState('');

  const reload = useCallback(() => api('/household/me').then(setData).catch((e) => { if (e.status === 401) setData(null); else setNotice(e.message); }), []);

  useEffect(() => {
    document.title = 'My reading dashboard · We Run These Streetz';
    const m = location.hash.match(/^#login=([A-Za-z0-9_-]+)$/);
    if (m) {
      try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ }
      api('/household/session', { method: 'POST', body: { token: m[1] } }).then(reload).catch((e) => { setNotice(e.message); setData(null); });
    } else reload();
  }, [reload]);

  return (
    <div className="auth-shell">
      <div className="public-wrap">
        <header className="public-head">
          <a className="brand" href="https://werunthesestreetz.com/"><BrandLockup variant="wordmark" on="auto" /></a>
          <span className="small muted">Reading dashboard</span>
        </header>
        <div className="sr-only" role="status" aria-live="polite">{live}</div>
        {live && <div className="info small" aria-hidden="true">{live}</div>}
        {data === undefined && <div className="card muted" role="status">Loading…</div>}
        {data === null && <SignIn notice={notice} />}
        {data && (
          <>
            <h1 className="display" style={{ fontSize: 'clamp(30px, 7vw, 44px)', margin: 0 }}>Hi, {data.household.firstName}</h1>
            {data.challenges.length === 0 && <div className="empty">No active challenges yet.</div>}
            {data.challenges.map((c) => (
              <div key={c.slug} className="stack-lg">
                <section className="hero" style={{ padding: 22 }}>
                  <div className="eyebrow">{c.pillar.toUpperCase()} · {c.startsOn ? `${formatDate(c.startsOn)} to ${formatDate(c.endsOn)}` : ''}</div>
                  <h2 style={{ fontFamily: 'var(--font-display)', fontWeight: 900, fontSize: 'clamp(28px, 6vw, 44px)', textTransform: 'uppercase', lineHeight: 0.95, margin: '8px 0 0' }}>{c.name}</h2>
                  <p>Goal: {c.goal}.{!c.loggingOpen ? ' This challenge is closed for logging.' : ''}</p>
                  {c.registrationOpen && <div style={{ marginTop: 8 }}><a className="btn btn-secondary btn-sm" href={`/c/${c.slug}`}>Add a reader</a></div>}
                </section>
                {c.readers.map((r) => <ReaderCard key={r.id} reader={r} challenge={c} reload={reload} announce={setLive} />)}
              </div>
            ))}
            <Profile data={data} reload={reload} announce={setLive} />
          </>
        )}
        <p className="small muted" style={{ textAlign: 'center' }}>Questions? Reply to any challenge email. · EventOS by We Run These Streetz LLC</p>
      </div>
    </div>
  );
}
