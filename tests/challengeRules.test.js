// Challenge rules engine (no database).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  READING_IS_A_FLEX_2027, validateRules, validateEntry, computeProgress, describeRules, priceOrder,
  validateDisplayName, todayIn,
} from '../src/domain/challengeRules.js';

const rules = validateRules(READING_IS_A_FLEX_2027.rules).rules;
const session = (min, date = '2027-01-10') => ({ metric: 'reading_minutes', quantity: min, date });

test('Reading Is a Flex 2027: 300 minutes across at least 10 sessions', () => {
  assert.ok(validateRules(READING_IS_A_FLEX_2027.rules).ok);
  assert.deepEqual(rules.goals.map((g) => [g.kind, g.target]), [['sum', 300], ['count', 10]]);
  assert.equal(rules.completion, 'all');
  assert.equal(describeRules(rules), '300 minutes and 10 reading sessions');
});

test('300 minutes in fewer than 10 sessions is not complete', () => {
  const p = computeProgress(rules, Array.from({ length: 5 }, () => session(60)));
  assert.equal(p.goals[0].current, 300);
  assert.equal(p.goals[0].met, true);
  assert.equal(p.goals[1].met, false);
  assert.equal(p.complete, false);
  assert.ok(!p.achievements.includes('finisher'));
});

test('10 sessions under 300 minutes is not complete; 10 sessions of 30 minutes is', () => {
  assert.equal(computeProgress(rules, Array.from({ length: 10 }, () => session(29))).complete, false);
  const done = computeProgress(rules, Array.from({ length: 10 }, () => session(30)));
  assert.equal(done.complete, true);
  assert.equal(done.percent, 100);
  assert.deepEqual(done.achievements.sort(), ['finisher', 'first-page', 'halfway', 'on-a-roll', 'ten-sessions']);
});

test('entries outside limits, windows or dates are refused', () => {
  const ctx = { today: '2027-01-20', startsOn: '2027-01-01', endsOn: '2027-03-31' };
  assert.ok(validateEntry(rules, session(30, '2027-01-20'), ctx).ok);
  assert.match(validateEntry(rules, session(30, '2027-01-21'), ctx).errors[0], /hasn’t happened/);
  assert.match(validateEntry(rules, session(30, '2027-01-01'), ctx).errors[0], /14 days back/);
  assert.match(validateEntry(rules, session(30, '2026-12-31'), { ...ctx, today: '2027-01-02' }).errors[0], /starts on/);
  assert.match(validateEntry(rules, session(30, '2027-04-01'), { ...ctx, today: '2027-04-02' }).errors[0], /ended on/);
  assert.match(validateEntry(rules, session(4, '2027-01-20'), ctx).errors[0], /at least 5/);
  assert.match(validateEntry(rules, session(241, '2027-01-20'), ctx).errors[0], /at most 240/);
  assert.match(validateEntry(rules, session(100, '2027-01-20'), { ...ctx, sameDayTotal: 550 }).errors[0], /600 minutes in one day/);
  assert.match(validateEntry(rules, { metric: 'nope', quantity: 1, date: '2027-01-20' }, ctx).errors[0], /Choose what/);
  assert.equal(validateEntry(rules, { ...session(30, '2027-01-20'), note: 'x'.repeat(500) }, ctx).entry.note.length, 120);
});

test('other measurement types: distance, learning hours, tasks and distinct days', () => {
  const v = validateRules({
    metrics: [
      { key: 'distance', label: 'Distance', type: 'quantity', unit: 'miles', maxPerEntry: 30 },
      { key: 'learning', label: 'Learning', type: 'quantity', unit: 'hours' },
      { key: 'tasks', label: 'Money skills', type: 'task', tasks: [{ key: 'budget', label: 'Make a budget' }, { key: 'save', label: 'Open a savings account' }] },
    ],
    goals: [
      { key: 'miles', kind: 'sum', metric: 'distance', target: 26.2 },
      { key: 'days', kind: 'distinct_days', metric: 'learning', target: 3 },
      { key: 'skills', kind: 'tasks', metric: 'tasks', target: 2 },
    ],
    completion: 'all',
    achievements: [{ key: 'done', label: 'Done', complete: true }],
  });
  assert.ok(v.ok, v.errors.join('; '));
  const p = computeProgress(v.rules, [
    { metric: 'distance', quantity: 13.1, date: '2027-01-01' }, { metric: 'distance', quantity: 13.1, date: '2027-01-02' },
    { metric: 'learning', quantity: 1, date: '2027-01-01' }, { metric: 'learning', quantity: 1, date: '2027-01-01' }, { metric: 'learning', quantity: 1, date: '2027-01-03' },
    { metric: 'tasks', quantity: 1, taskKey: 'budget', date: '2027-01-01' },
  ]);
  assert.equal(p.goals[0].met, true);
  assert.equal(p.goals[1].current, 2);
  assert.equal(p.complete, false);
  const t = validateEntry(v.rules, { metric: 'tasks', taskKey: 'budget', date: '2027-01-02' }, { today: '2027-01-02', tasksDone: ['budget'] });
  assert.match(t.errors[0], /already done/);
});

test('invalid rules are refused with readable errors', () => {
  const v = validateRules({ metrics: [{ key: 'Bad Key', label: '', type: 'x' }], goals: [{ key: 'g', kind: 'sum', metric: 'missing', target: -1 }] });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /key must start/.test(e)));
  assert.ok(v.errors.some((e) => /choose a measurement/.test(e)));
  assert.ok(v.errors.some((e) => /positive number/.test(e)));
  assert.equal(validateRules({}).ok, false);
});

test('pricing: individual per reader, family flat, discounts and seat codes', () => {
  assert.deepEqual(priceOrder({ kind: 'individual', priceCents: 1500 }, { participants: 2 }), { subtotalCents: 3000, discountCents: 0, totalCents: 3000, funding: 'self' });
  assert.equal(priceOrder({ kind: 'family', priceCents: 4000 }, { participants: 4 }).totalCents, 4000);
  assert.equal(priceOrder({ kind: 'family', priceCents: 4000 }, { code: { kind: 'percent', percentOff: 25 } }).totalCents, 3000);
  assert.equal(priceOrder({ kind: 'individual', priceCents: 1500 }, { code: { kind: 'amount', amountOffCents: 9999 } }).totalCents, 0);
  assert.equal(priceOrder({ kind: 'individual', priceCents: 0 }).funding, 'free');
  const s = priceOrder({ kind: 'family', priceCents: 4000 }, { participants: 3, code: { kind: 'seat', funding: 'sponsor' } });
  assert.deepEqual([s.totalCents, s.funding], [0, 'sponsor']);
});

test('reader names: first name or nickname, never contact details', () => {
  assert.equal(validateDisplayName('  Maya ').value, 'Maya');
  assert.ok(validateDisplayName('Mary Ann').ok);
  assert.ok(validateDisplayName('José').ok);
  assert.ok(validateDisplayName('DJ').ok);
  for (const bad of ['', 'kid@example.com', '555 123 4567', 'Maya Lynn Johnson', 'www.site.com', '<script>', '@maya']) assert.equal(validateDisplayName(bad).ok, false, bad);
});

test('today in the challenge time zone', () => {
  assert.equal(todayIn('America/New_York', new Date('2027-01-02T03:00:00Z')), '2027-01-01');
  assert.equal(todayIn('UTC', new Date('2027-01-02T03:00:00Z')), '2027-01-02');
});
