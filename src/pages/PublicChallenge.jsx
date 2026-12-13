// Public challenge page and registration (/c/:slug).
// Readers are a first name or nickname and an age group. A parent or guardian
// registers and consents for readers under 18. Nothing about readers is public.
// Proprietary and confidential. © We Run These Streetz LLC.

import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { BrandLockup } from '../components/Brand.jsx';
import { formatDate } from '../components/ui.jsx';

export const money = (c) => (c ? `$${(c / 100).toFixed(2).replace(/\.00$/, '')}` : 'Free');
const KIND_NOTE = { individual: 'per reader', family: 'per household', organization: 'seat block' };

function PackageChoice({ pkg, checked, onChange }) {
  return (
    <label className={`choice radio${checked ? ' on' : ''}`}>
      <input type="radio" name="package" checked={checked} onChange={onChange} style={{ marginTop: 4 }} />
      <span className="stack" style={{ gap: 2 }}>
        <strong>{pkg.name} · {money(pkg.priceCents)} <span className="small muted">{pkg.priceCents ? KIND_NOTE[pkg.kind] : ''}</span></strong>
        <span className="small muted">
          {pkg.kind === 'family' ? `Up to ${pkg.seats} readers. ` : pkg.kind === 'organization' ? `${pkg.seats} reader seats for a school, library or group, shared with a code. ` : ''}
          {pkg.includesMedal ? 'Finisher medal included. ' : ''}{pkg.description}
        </span>
      </span>
    </label>
  );
}

function Readers({ readers, setReaders, max }) {
  const update = (i, k, v) => setReaders(readers.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 10 }}>
      <legend className="small" style={{ fontWeight: 700, marginBottom: 6 }}>Readers</legend>
      <p className="small muted" style={{ margin: 0 }}>Use a first name or nickname only. We never ask for a reader’s full name, birth date, school or contact details, and readers never appear publicly.</p>
      {readers.map((r, i) => (
        <div key={i} className="grid-2" style={{ alignItems: 'end' }}>
          <div className="field"><label htmlFor={`rd-${i}`}>Reader {i + 1}: first name or nickname</label><input id={`rd-${i}`} className="input" maxLength={30} autoComplete="off" value={r.displayName} onChange={(e) => update(i, 'displayName', e.target.value)} /></div>
          <div className="row" style={{ gap: 8, alignItems: 'end' }}>
            <div className="field" style={{ flex: 1 }}>
              <label htmlFor={`ab-${i}`}>Age group</label>
              <select id={`ab-${i}`} className="input" value={r.ageBand} onChange={(e) => update(i, 'ageBand', e.target.value)}>
                <option value="">Choose</option><option value="under_13">Under 13</option><option value="13_17">13 to 17</option><option value="adult">18 or older</option>
              </select>
            </div>
            {readers.length > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReaders(readers.filter((_, j) => j !== i))} aria-label={`Remove reader ${i + 1}`}>Remove</button>}
          </div>
        </div>
      ))}
      {readers.length < max && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => setReaders([...readers, { displayName: '', ageBand: '' }])}>Add a reader</button></div>}
    </fieldset>
  );
}

export default function PublicChallenge({ slug }) {
  const [ch, setCh] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [signedIn, setSignedIn] = useState(null); // household, when already signed in
  const [pkgId, setPkgId] = useState('');
  const [adult, setAdult] = useState({ firstName: '', lastName: '', email: '', zip: '' });
  const [readers, setReaders] = useState([{ displayName: '', ageBand: '' }]);
  const [ship, setShip] = useState({ line1: '', line2: '', city: '', state: '', postal: '' });
  const [orgName, setOrgName] = useState('');
  const [code, setCode] = useState('');
  const [quote, setQuote] = useState(null);
  const [codeMsg, setCodeMsg] = useState('');
  const [checks, setChecks] = useState({ isAdult: false, guardianConsent: false, acceptTerms: false, marketingConsent: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const params = new URLSearchParams(location.search);
  const paid = params.get('registered') === '1';
  const canceled = params.get('canceled') === '1';

  useEffect(() => {
    api(`/public/challenges/${encodeURIComponent(slug)}`)
      .then(({ challenge }) => {
        setCh(challenge);
        document.title = `${challenge.name} · We Run These Streetz`;
        setPkgId(challenge.packages[0]?.id ?? '');
      })
      .catch((e) => setLoadError(e.status === 404 ? 'This challenge page isn’t available yet.' : e.message));
    api('/household/me').then((r) => setSignedIn(r.household)).catch(() => setSignedIn(null));
  }, [slug]);

  const pkg = ch?.packages.find((p) => p.id === pkgId);
  const isOrg = pkg?.kind === 'organization';
  const maxReaders = pkg?.kind === 'family' ? pkg.seats : 10;
  const minors = readers.some((r) => r.ageBand && r.ageBand !== 'adult');
  const needsShipping = pkg?.includesMedal && ch?.fulfillment.ship && !signedIn;
  const base = useMemo(() => (!pkg ? 0 : pkg.kind === 'individual' ? pkg.priceCents * Math.max(1, readers.length) : pkg.priceCents), [pkg, readers.length]);
  const total = quote ? quote.totalCents : base;

  useEffect(() => { setQuote(null); setCodeMsg(''); }, [pkgId, readers.length]);
  useEffect(() => { if (readers.length > maxReaders) setReaders(readers.slice(0, maxReaders)); }, [maxReaders]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyCode = async () => {
    setCodeMsg('');
    setQuote(null);
    if (!code.trim()) return;
    try {
      const q = await api(`/public/challenges/${encodeURIComponent(slug)}/quote`, { method: 'POST', body: { packageId: pkgId, participants: readers.length, code } });
      setQuote(q);
      setCodeMsg(q.codeLabel);
    } catch (e) {
      setCodeMsg(e.message);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = {
        packageId: pkgId, code: code.trim() || undefined, acceptTerms: checks.acceptTerms, marketingConsent: checks.marketingConsent,
        ...(isOrg ? { organizationName: orgName } : { participants: readers, guardianConsent: checks.guardianConsent }),
        ...(signedIn ? {} : { household: adult, isAdult: checks.isAdult, shipping: needsShipping ? ship : undefined }),
      };
      const path = signedIn ? `/household/challenges/${encodeURIComponent(slug)}/register` : `/public/challenges/${encodeURIComponent(slug)}/register`;
      const r = await api(path, { method: 'POST', body });
      if (r.checkoutUrl) {
        location.assign(r.checkoutUrl);
        return;
      }
      setDone(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const setC = (k) => (e) => setChecks((x) => ({ ...x, [k]: e.target.checked }));
  const setA = (k) => (e) => setAdult((x) => ({ ...x, [k]: e.target.value }));
  const setS = (k) => (e) => setShip((x) => ({ ...x, [k]: e.target.value }));

  return (
    <div className="auth-shell">
      <div className="public-wrap">
        <header className="public-head">
          <a className="brand" href="https://werunthesestreetz.com/"><BrandLockup variant="wordmark" on="auto" /></a>
          <a className="small" href="/my">My reading dashboard</a>
        </header>

        {loadError && <div className="card"><h1 className="display" style={{ fontSize: 28 }}>Challenge not found</h1><p className="muted">{loadError}</p></div>}
        {!ch && !loadError && <div className="card muted" role="status">Loading challenge…</div>}

        {ch && (
          <>
            <section className="hero" style={{ padding: 28 }}>
              <div className="eyebrow">{ch.pillar.toUpperCase()} · We Run These Streetz</div>
              <h1 style={{ fontSize: 'clamp(34px, 8vw, 56px)' }}>{ch.name}</h1>
              <p>{ch.tagline || `Finish: ${ch.goal}.`}</p>
              <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                {ch.startsOn && <span className="pill neutral">{formatDate(ch.startsOn)} to {formatDate(ch.endsOn)}</span>}
                <span className="pill neutral">Goal: {ch.goal}</span>
              </div>
            </section>

            {ch.description && <div className="card"><p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{ch.description}</p></div>}

            <div className="card stack">
              <h2 className="display" style={{ fontSize: 24 }}>How it works</h2>
              <ol className="bullets" style={{ paddingLeft: 20 }}>
                <li>Register your readers (a parent or guardian registers anyone under 18).</li>
                <li>Log each reading session in your dashboard: the date and how long you read.</li>
                <li>Finish {ch.goal} to complete the challenge and earn digital badges along the way.</li>
                {ch.packages.some((p) => p.includesMedal) && <li>Options with a medal: finishers get the {ch.medalLabel.toLowerCase()}{ch.fulfillment.ship ? ' by mail' : ''}{ch.fulfillment.pickup ? `${ch.fulfillment.ship ? ' or' : ''} at pickup` : ''}, while supplies last.</li>}
              </ol>
            </div>

            {(done || paid) && (
              <div className="card" role="status">
                <h2 className="display" style={{ fontSize: 26 }}>You’re registered</h2>
                <p style={{ margin: 0 }}>{signedIn ? <>Your readers are in your <a href="/my">reading dashboard</a>.</> : <>We emailed {done?.email ? <strong>{done.email}</strong> : 'you'} a link to your reading dashboard. Open it to start logging reading.</>}</p>
              </div>
            )}
            {canceled && !done && <div className="info small">Payment was canceled, so the registration wasn’t completed. You can try again below.</div>}
            {!done && !paid && !ch.registrationOpen && <div className="card"><strong>Registration is closed.</strong> <span className="muted">{ch.contactEmail ? `Questions? ${ch.contactEmail}` : ''}</span></div>}

            {!done && !paid && ch.registrationOpen && (
              <form className="card stack" onSubmit={submit} noValidate>
                <h2 className="display" style={{ fontSize: 26 }}>Register</h2>
                {signedIn && <div className="info small">Signed in as {signedIn.email}. New readers join your dashboard.</div>}
                <fieldset className="choices one-col" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="small" style={{ fontWeight: 700, marginBottom: 6 }}>Choose an option</legend>
                  {ch.packages.map((p) => <PackageChoice key={p.id} pkg={p} checked={p.id === pkgId} onChange={() => setPkgId(p.id)} />)}
                </fieldset>

                {!signedIn && (
                  <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 10 }}>
                    <legend className="small" style={{ fontWeight: 700, marginBottom: 6 }}>{isOrg ? 'Contact person' : 'Parent, guardian or adult reader'}</legend>
                    <div className="grid-2">
                      <div className="field"><label htmlFor="a-first">First name</label><input id="a-first" className="input" autoComplete="given-name" value={adult.firstName} onChange={setA('firstName')} /></div>
                      <div className="field"><label htmlFor="a-last">Last name</label><input id="a-last" className="input" autoComplete="family-name" value={adult.lastName} onChange={setA('lastName')} /></div>
                      <div className="field"><label htmlFor="a-email">Email</label><input id="a-email" className="input" type="email" autoComplete="email" value={adult.email} onChange={setA('email')} /></div>
                      <div className="field"><label htmlFor="a-zip">ZIP code (optional)</label><input id="a-zip" className="input" inputMode="numeric" autoComplete="postal-code" value={adult.zip} onChange={setA('zip')} /></div>
                    </div>
                    <label className="check-row"><input type="checkbox" checked={checks.isAdult} onChange={setC('isAdult')} /><span>I’m 18 or older.</span></label>
                  </fieldset>
                )}

                {isOrg
                  ? <div className="field"><label htmlFor="o-name">Organization name</label><input id="o-name" className="input" autoComplete="organization" value={orgName} onChange={(e) => setOrgName(e.target.value)} /><span className="small muted">After payment we email a seat code. Share it with your readers’ families: each family registers with the code and their readers are covered.</span></div>
                  : <Readers readers={readers} setReaders={setReaders} max={maxReaders} />}

                {needsShipping && !isOrg && (
                  <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: 10 }}>
                    <legend className="small" style={{ fontWeight: 700, marginBottom: 6 }}>Medal mailing address {ch.fulfillment.pickup ? '(optional: leave empty to pick up)' : '(you can add it later)'}</legend>
                    <div className="field"><label htmlFor="s-1">Street address</label><input id="s-1" className="input" autoComplete="address-line1" value={ship.line1} onChange={setS('line1')} /></div>
                    <div className="field"><label htmlFor="s-2">Apartment, suite (optional)</label><input id="s-2" className="input" autoComplete="address-line2" value={ship.line2} onChange={setS('line2')} /></div>
                    <div className="grid-2">
                      <div className="field"><label htmlFor="s-c">City</label><input id="s-c" className="input" autoComplete="address-level2" value={ship.city} onChange={setS('city')} /></div>
                      <div className="row" style={{ gap: 8 }}>
                        <div className="field" style={{ flex: 1 }}><label htmlFor="s-s">State</label><input id="s-s" className="input" autoComplete="address-level1" value={ship.state} onChange={setS('state')} /></div>
                        <div className="field" style={{ flex: 1 }}><label htmlFor="s-p">ZIP</label><input id="s-p" className="input" autoComplete="postal-code" value={ship.postal} onChange={setS('postal')} /></div>
                      </div>
                    </div>
                  </fieldset>
                )}

                <div className="field">
                  <label htmlFor="c-code">Promo or seat code (optional)</label>
                  <div className="row" style={{ gap: 8 }}>
                    <input id="c-code" className="input" style={{ textTransform: 'uppercase', flex: 1 }} value={code} onChange={(e) => { setCode(e.target.value); setQuote(null); setCodeMsg(''); }} />
                    <button type="button" className="btn btn-secondary" onClick={applyCode} disabled={!code.trim() || !pkgId}>Apply</button>
                  </div>
                  {codeMsg && <span className={`small ${quote ? '' : 'muted'}`} role="status">{codeMsg}</span>}
                </div>

                <div className="stack" style={{ gap: 8 }}>
                  {!isOrg && minors && <label className="check-row"><input type="checkbox" checked={checks.guardianConsent} onChange={setC('guardianConsent')} /><span>I’m the parent or legal guardian of the readers under 18, and I consent to their taking part and to We Run These Streetz keeping their first name or nickname, age group and reading log for this challenge.</span></label>}
                  <label className="check-row"><input type="checkbox" checked={checks.acceptTerms} onChange={setC('acceptTerms')} /><span>I accept the challenge terms and privacy notice.</span></label>
                  <label className="check-row"><input type="checkbox" checked={checks.marketingConsent} onChange={setC('marketingConsent')} /><span>Email me about future We Run These Streetz programs and events (optional; this is only about you, never your readers).</span></label>
                </div>

                <dl className="kv">
                  <dt>{pkg?.name ?? 'Option'}</dt><dd>{money(base)}</dd>
                  {quote?.discountCents > 0 && <><dt>{quote.codeLabel}</dt><dd>−{money(quote.discountCents)}</dd></>}
                  <dt className="total">Total</dt><dd className="total">{money(total)}</dd>
                </dl>
                {error && <div className="warn-box small" role="alert">{error}</div>}
                <button className="btn btn-primary" type="submit" disabled={busy || !pkgId}>{busy ? 'Working…' : total > 0 ? `Continue to payment · ${money(total)}` : 'Register'}</button>
                {total > 0 && <p className="small muted" style={{ margin: 0 }}>Payments are processed securely by Stripe. EventOS never sees your card number.</p>}
              </form>
            )}
          </>
        )}
        <p className="small muted" style={{ textAlign: 'center' }}>EventOS — Developed and Distributed by We Run These Streetz LLC</p>
      </div>
    </div>
  );
}
