// Challenge rules engine, shared by the server and the browser.
//
// A challenge's rules are data that administrators edit in the admin center,
// never code. Each participant keeps the rules version they registered under,
// so a rule change never moves anyone's finish line without an administrator
// deciding to apply it to existing participants.
//
// Rules shape (version 1):
//   metrics:      what participants log. type 'quantity' (a number in a unit) or
//                 'task' (pick a task from a list; each counts once).
//   goals:        what completion needs. kind 'sum' (total of a metric),
//                 'count' (number of separate entries), 'distinct_days' (days
//                 with at least one entry) or 'tasks' (distinct tasks done).
//   completion:   'all' goals or 'any' goal.
//   achievements: digital badges. { goal, at } earns at a goal value;
//                 { complete: true } earns on completion.
//   logging:      how far back entries can be dated, the optional note.
//
// Proprietary and confidential. © We Run These Streetz LLC.

export const RULES_FORMAT = 1;

export const UNITS = {
  minutes: { label: 'minutes', step: 1 },
  hours: { label: 'hours', step: 0.25 },
  pages: { label: 'pages', step: 1 },
  books: { label: 'books', step: 1 },
  miles: { label: 'miles', step: 0.01 },
  km: { label: 'kilometers', step: 0.01 },
  sessions: { label: 'sessions', step: 1 },
  count: { label: 'times', step: 1 },
};

/** Measurement types administrators can start from. Future 4Ws activities add entries here. */
export const METRIC_PRESETS = [
  { key: 'reading_minutes', label: 'Reading time', type: 'quantity', unit: 'minutes', pillar: 'wisdom', minPerEntry: 5, maxPerEntry: 240, maxPerDay: 600 },
  { key: 'learning_hours', label: 'Learning time', type: 'quantity', unit: 'hours', pillar: 'wisdom', minPerEntry: 0.25, maxPerEntry: 8, maxPerDay: 12 },
  { key: 'pages_read', label: 'Pages read', type: 'quantity', unit: 'pages', pillar: 'wisdom', minPerEntry: 1, maxPerEntry: 500, maxPerDay: 1000 },
  { key: 'distance', label: 'Distance', type: 'quantity', unit: 'miles', pillar: 'wellness', minPerEntry: 0.1, maxPerEntry: 50, maxPerDay: 100 },
  { key: 'sessions', label: 'Sessions', type: 'quantity', unit: 'sessions', pillar: 'wellness', minPerEntry: 1, maxPerEntry: 1, maxPerDay: 5 },
  { key: 'tasks', label: 'Tasks', type: 'task', unit: 'count', pillar: 'work', tasks: [] },
];

export const GOAL_KINDS = {
  sum: 'Total of a measurement',
  count: 'Number of separate entries',
  distinct_days: 'Number of different days',
  tasks: 'Number of different tasks done',
};

/**
 * Reading Is a Flex: The 2027 Literacy Challenge.
 * The requirement: 300 minutes of reading across at least 10 separate reading
 * sessions. The per-entry and per-day limits are editable defaults.
 */
export const READING_IS_A_FLEX_2027 = {
  id: 'reading-is-a-flex-2027',
  name: 'Reading Is a Flex: The 2027 Literacy Challenge',
  slug: 'reading-is-a-flex-2027',
  pillar: 'wisdom',
  tagline: 'Read 300 minutes across at least 10 reading sessions.',
  rules: {
    format: RULES_FORMAT,
    metrics: [
      { key: 'reading_minutes', label: 'Reading time', type: 'quantity', unit: 'minutes', minPerEntry: 5, maxPerEntry: 240, maxPerDay: 600 },
    ],
    goals: [
      { key: 'minutes', label: 'Minutes read', kind: 'sum', metric: 'reading_minutes', target: 300 },
      { key: 'sessions', label: 'Reading sessions', kind: 'count', metric: 'reading_minutes', target: 10 },
    ],
    completion: 'all',
    achievements: [
      { key: 'first-page', label: 'First Chapter', description: 'Logged your first reading session.', goal: 'sessions', at: 1 },
      { key: 'on-a-roll', label: 'On a Roll', description: 'Five reading sessions.', goal: 'sessions', at: 5 },
      { key: 'halfway', label: 'Halfway Flex', description: '150 minutes read.', goal: 'minutes', at: 150 },
      { key: 'ten-sessions', label: 'Ten Strong', description: 'Ten reading sessions.', goal: 'sessions', at: 10 },
      { key: 'finisher', label: 'Reading Is a Flex Finisher', description: 'Completed the challenge.', complete: true },
    ],
    logging: { backdateDays: 14, allowFuture: false, noteLabel: 'Book title (optional)', noteMax: 120 },
  },
};

export const TEMPLATES = { [READING_IS_A_FLEX_2027.id]: READING_IS_A_FLEX_2027 };

const KEY_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clean = (v, max) => (v == null ? '' : String(v).trim().slice(0, max));

/**
 * Validates and normalizes rules. Returns { ok, errors, rules }.
 * Normalized rules contain only known fields, so stored rules are always clean.
 */
export function validateRules(input) {
  const errors = [];
  const r = input && typeof input === 'object' ? input : {};
  const metrics = Array.isArray(r.metrics) ? r.metrics : [];
  const goals = Array.isArray(r.goals) ? r.goals : [];
  const achievements = Array.isArray(r.achievements) ? r.achievements : [];
  if (!metrics.length) errors.push('Add at least one measurement.');
  if (metrics.length > 10) errors.push('Use 10 measurements or fewer.');
  if (!goals.length) errors.push('Add at least one goal.');
  if (goals.length > 10) errors.push('Use 10 goals or fewer.');
  if (achievements.length > 30) errors.push('Use 30 achievements or fewer.');

  const outMetrics = [];
  const metricKeys = new Set();
  metrics.forEach((m, i) => {
    const n = `Measurement ${i + 1}`;
    const key = clean(m?.key, 40);
    if (!KEY_RE.test(key)) errors.push(`${n}: the key must start with a letter and use lowercase letters, numbers, - or _.`);
    else if (metricKeys.has(key)) errors.push(`${n}: the key "${key}" is used twice.`);
    metricKeys.add(key);
    const label = clean(m?.label, 60);
    if (!label) errors.push(`${n}: add a label.`);
    const type = m?.type === 'task' ? 'task' : m?.type === 'quantity' ? 'quantity' : null;
    if (!type) errors.push(`${n}: the type must be quantity or task.`);
    const unit = UNITS[m?.unit] ? m.unit : type === 'task' ? 'count' : null;
    if (!unit) errors.push(`${n}: choose a unit.`);
    const out = { key, label, type, unit };
    if (type === 'quantity') {
      for (const f of ['minPerEntry', 'maxPerEntry', 'maxPerDay']) {
        const v = m?.[f];
        if (v == null || v === '') continue;
        if (!isNum(v) || v <= 0 || v > 100000) errors.push(`${n}: ${f} must be a positive number.`);
        else out[f] = v;
      }
      if (out.minPerEntry && out.maxPerEntry && out.minPerEntry > out.maxPerEntry) errors.push(`${n}: the minimum per entry is above the maximum.`);
      if (out.maxPerEntry && out.maxPerDay && out.maxPerEntry > out.maxPerDay) errors.push(`${n}: the maximum per entry is above the daily maximum.`);
    }
    if (type === 'task') {
      const tasks = Array.isArray(m?.tasks) ? m.tasks : [];
      if (!tasks.length) errors.push(`${n}: add at least one task.`);
      const tk = new Set();
      out.tasks = tasks.slice(0, 100).map((t, j) => {
        const k = clean(t?.key, 40);
        if (!KEY_RE.test(k)) errors.push(`${n}, task ${j + 1}: the key must start with a letter and use lowercase letters, numbers, - or _.`);
        else if (tk.has(k)) errors.push(`${n}: the task key "${k}" is used twice.`);
        tk.add(k);
        const l = clean(t?.label, 120);
        if (!l) errors.push(`${n}, task ${j + 1}: add a label.`);
        return { key: k, label: l };
      });
    }
    outMetrics.push(out);
  });

  const outGoals = [];
  const goalKeys = new Set();
  goals.forEach((g, i) => {
    const n = `Goal ${i + 1}`;
    const key = clean(g?.key, 40);
    if (!KEY_RE.test(key)) errors.push(`${n}: the key must start with a letter and use lowercase letters, numbers, - or _.`);
    else if (goalKeys.has(key)) errors.push(`${n}: the key "${key}" is used twice.`);
    goalKeys.add(key);
    const kind = GOAL_KINDS[g?.kind] ? g.kind : null;
    if (!kind) errors.push(`${n}: choose what the goal counts.`);
    const metric = outMetrics.find((m) => m.key === g?.metric);
    if (!metric) errors.push(`${n}: choose a measurement.`);
    if (kind === 'tasks' && metric && metric.type !== 'task') errors.push(`${n}: "different tasks" needs a task measurement.`);
    if (kind === 'sum' && metric && metric.type !== 'quantity') errors.push(`${n}: a total needs a quantity measurement.`);
    if (!isNum(g?.target) || g.target <= 0 || g.target > 1000000) errors.push(`${n}: the target must be a positive number.`);
    if (kind === 'tasks' && metric?.tasks && isNum(g?.target) && g.target > metric.tasks.length) errors.push(`${n}: the target is more than the number of tasks.`);
    outGoals.push({ key, label: clean(g?.label, 60) || metric?.label || key, kind, metric: g?.metric, target: g?.target });
  });

  const outAch = [];
  const achKeys = new Set();
  achievements.forEach((a, i) => {
    const n = `Achievement ${i + 1}`;
    const key = clean(a?.key, 40);
    if (!KEY_RE.test(key)) errors.push(`${n}: the key must start with a letter and use lowercase letters, numbers, - or _.`);
    else if (achKeys.has(key)) errors.push(`${n}: the key "${key}" is used twice.`);
    achKeys.add(key);
    const label = clean(a?.label, 60);
    if (!label) errors.push(`${n}: add a name.`);
    const out = { key, label, description: clean(a?.description, 160) };
    if (a?.complete) out.complete = true;
    else {
      if (!goalKeys.has(a?.goal)) errors.push(`${n}: choose the goal it follows.`);
      if (!isNum(a?.at) || a.at <= 0) errors.push(`${n}: set the value that earns it.`);
      out.goal = a?.goal;
      out.at = a?.at;
    }
    outAch.push(out);
  });

  const lg = r.logging && typeof r.logging === 'object' ? r.logging : {};
  const backdateDays = lg.backdateDays == null ? 14 : lg.backdateDays;
  if (!Number.isInteger(backdateDays) || backdateDays < 0 || backdateDays > 366) errors.push('Logging: backdating must be 0 to 366 days.');
  const noteMax = lg.noteMax == null ? 120 : lg.noteMax;
  if (!Number.isInteger(noteMax) || noteMax < 0 || noteMax > 200) errors.push('Logging: the note length must be 0 to 200 characters.');
  const completion = r.completion === 'any' ? 'any' : 'all';

  const rules = {
    format: RULES_FORMAT,
    metrics: outMetrics,
    goals: outGoals,
    completion,
    achievements: outAch,
    logging: { backdateDays, allowFuture: Boolean(lg.allowFuture), noteLabel: clean(lg.noteLabel, 60) || 'Note (optional)', noteMax },
  };
  return { ok: errors.length === 0, errors, rules };
}

/** One-line description of what completion takes, for public pages. */
export function describeRules(rules) {
  const parts = (rules?.goals ?? []).map((g) => {
    const m = rules.metrics.find((x) => x.key === g.metric);
    const unit = m ? UNITS[m.unit]?.label ?? m.unit : '';
    if (g.kind === 'sum') return `${fmt(g.target)} ${unit}`;
    if (g.kind === 'count') return `${fmt(g.target)} ${(g.label || 'entries').toLowerCase()}`;
    if (g.kind === 'distinct_days') return `${fmt(g.target)} different days`;
    if (g.kind === 'tasks') return `${fmt(g.target)} different tasks`;
    return '';
  }).filter(Boolean);
  return parts.join(rules?.completion === 'any' ? ' or ' : ' and ');
}
const fmt = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

// ---------- Dates ----------

/** Today's date (YYYY-MM-DD) in a time zone. */
export function todayIn(timeZone = 'America/New_York', now = new Date()) {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (t) => p.find((x) => x.type === t).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function dayDiff(a, b) {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}
const toDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? '').slice(0, 10));

/**
 * Checks one activity entry against the rules and the challenge window.
 * `sameDayTotal`: what this participant already logged for this metric that day.
 * Returns { ok, errors, entry } with a normalized entry.
 */
export function validateEntry(rules, input, { today, startsOn = null, endsOn = null, sameDayTotal = 0, tasksDone = [] } = {}) {
  const errors = [];
  const metric = rules.metrics.find((m) => m.key === input?.metric);
  if (!metric) return { ok: false, errors: ['Choose what you are logging.'], entry: null };
  const date = String(input?.date ?? '');
  if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) errors.push('Choose a valid date.');
  else {
    if (!rules.logging.allowFuture && today && dayDiff(date, today) > 0) errors.push('You can’t log a day that hasn’t happened yet.');
    if (today && dayDiff(today, date) > rules.logging.backdateDays) errors.push(`Entries can be up to ${rules.logging.backdateDays} days back.`);
    if (startsOn && dayDiff(date, toDate(startsOn)) < 0) errors.push(`The challenge starts on ${toDate(startsOn)}.`);
    if (endsOn && dayDiff(date, toDate(endsOn)) > 0) errors.push(`The challenge ended on ${toDate(endsOn)}.`);
  }
  const note = clean(input?.note, rules.logging.noteMax);
  const entry = { metric: metric.key, date, note: note || null, quantity: 1, taskKey: null };
  if (metric.type === 'quantity') {
    const q = Number(input?.quantity);
    const unit = UNITS[metric.unit]?.label ?? metric.unit;
    if (!Number.isFinite(q) || q <= 0) errors.push(`Enter the ${unit}.`);
    else {
      if (metric.minPerEntry && q < metric.minPerEntry) errors.push(`An entry needs at least ${fmt(metric.minPerEntry)} ${unit}.`);
      if (metric.maxPerEntry && q > metric.maxPerEntry) errors.push(`One entry can be at most ${fmt(metric.maxPerEntry)} ${unit}.`);
      if (metric.maxPerDay && sameDayTotal + q > metric.maxPerDay) errors.push(`That’s more than ${fmt(metric.maxPerDay)} ${unit} in one day.`);
    }
    entry.quantity = Math.round(q * 100) / 100;
  } else {
    const task = metric.tasks.find((t) => t.key === input?.taskKey);
    if (!task) errors.push('Choose a task.');
    else if (tasksDone.includes(task.key)) errors.push('That task is already done.');
    entry.taskKey = task?.key ?? null;
  }
  return { ok: errors.length === 0, errors, entry };
}

/**
 * Progress from a participant's (non-voided) activities.
 * activities: [{ metric, quantity, taskKey, date }]
 */
export function computeProgress(rules, activities = []) {
  const byMetric = {};
  for (const m of rules.metrics) byMetric[m.key] = { sum: 0, count: 0, days: new Set(), tasks: new Set() };
  for (const a of activities) {
    const b = byMetric[a.metric];
    if (!b) continue;
    b.sum += Number(a.quantity) || 0;
    b.count += 1;
    b.days.add(toDate(a.date));
    if (a.taskKey) b.tasks.add(a.taskKey);
  }
  const goals = rules.goals.map((g) => {
    const b = byMetric[g.metric] ?? { sum: 0, count: 0, days: new Set(), tasks: new Set() };
    const current = g.kind === 'sum' ? Math.round(b.sum * 100) / 100 : g.kind === 'count' ? b.count : g.kind === 'distinct_days' ? b.days.size : b.tasks.size;
    const metric = rules.metrics.find((m) => m.key === g.metric);
    return {
      key: g.key, label: g.label, kind: g.kind, metric: g.metric,
      unit: g.kind === 'sum' ? metric?.unit : g.kind === 'count' ? 'sessions' : g.kind === 'distinct_days' ? 'days' : 'tasks',
      current, target: g.target, met: current >= g.target,
      percent: Math.min(100, Math.floor((current / g.target) * 100)),
    };
  });
  const complete = goals.length > 0 && (rules.completion === 'any' ? goals.some((g) => g.met) : goals.every((g) => g.met));
  const value = Object.fromEntries(goals.map((g) => [g.key, g.current]));
  const achievements = rules.achievements.filter((a) => (a.complete ? complete : (value[a.goal] ?? 0) >= a.at)).map((a) => a.key);
  const percent = goals.length ? Math.floor(goals.reduce((s, g) => s + g.percent, 0) / goals.length) : 0;
  const totals = Object.fromEntries(Object.entries(byMetric).map(([k, b]) => [k, { sum: Math.round(b.sum * 100) / 100, entries: b.count, days: b.days.size }]));
  return { goals, complete, percent: complete ? 100 : percent, achievements, totals };
}

// ---------- Pricing ----------

/**
 * Price of an order. Seat codes cover one seat per participant; discount codes
 * take a percent or amount off the package price. Never below zero.
 */
export function priceOrder(pkg, { participants = 1, code = null } = {}) {
  const base = pkg.kind === 'individual' ? pkg.priceCents * participants : pkg.priceCents;
  let discount = 0;
  let funding = base === 0 ? 'free' : 'self';
  if (code) {
    if (code.kind === 'seat') {
      discount = base;
      funding = code.funding === 'sponsor' ? 'sponsor' : 'organization';
    } else if (code.kind === 'percent') discount = Math.round((base * Math.min(100, Math.max(0, code.percentOff))) / 100);
    else if (code.kind === 'amount') discount = Math.min(base, Math.max(0, code.amountOffCents));
  }
  const total = Math.max(0, base - discount);
  if (total === 0 && funding === 'self') funding = 'free';
  return { subtotalCents: base, discountCents: discount, totalCents: total, funding };
}

// ---------- Youth safeguards ----------

export const AGE_BANDS = { under_13: 'Under 13', '13_17': '13 to 17', adult: '18 or older' };
export const GUARDIAN_CONSENT_VERSION = 'wisdom-guardian-2026-12';

/**
 * Reader names are a first name or nickname only. Refuses anything that looks
 * like contact details (email, phone, handle or web address).
 */
export function validateDisplayName(v) {
  const s = clean(v, 60).replace(/\s+/g, ' ');
  if (!s) return { ok: false, error: 'Enter a first name or nickname for each reader.' };
  if (s.length > 30) return { ok: false, error: 'Use a first name or nickname of 30 characters or fewer.' };
  if (/[@/\\:]|www\.|https?|\.(com|org|net)\b/i.test(s) || /\d{3,}/.test(s)) return { ok: false, error: 'Reader names can’t include contact details. Use a first name or nickname.' };
  if (!/^[\p{L}\p{M}][\p{L}\p{M}0-9 .'’-]*$/u.test(s)) return { ok: false, error: 'Use letters for reader names (a first name or nickname).' };
  if (s.split(' ').length > 2) return { ok: false, error: 'Use a first name or nickname only, not a full name.' };
  return { ok: true, value: s };
}
