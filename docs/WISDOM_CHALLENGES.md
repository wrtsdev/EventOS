# WISDOM challenges: Reading Is a Flex 2027

EventOS now runs WISDOM challenges, starting with **Reading Is a Flex: The 2027 Literacy Challenge**. A reader finishes after **300 minutes of reading across at least 10 separate reading sessions**.

The same engine handles future 4Ws challenges, and all challenge content is data. Administrators edit the following in the admin center, with no code changes:
- measurements
- goals
- badges
- options
- codes
- dates
- medal stock

This document covers the development plan, schema changes, API, testing criteria, security and the deployment checklist.

Proprietary and confidential. © We Run These Streetz LLC.

---

## 1. Development plan

### Delivered in this MVP (branch `wisdom-challenges`)

| Area | What it does |
| --- | --- |
| **Challenge engine** (`src/domain/challengeRules.js`, shared by server and browser) | **Measurement types:** reading minutes, learning hours, pages, distance and sessions (all *quantity* measures), plus *task* completion. New presets cover future 4Ws activities.<br><br>**Goal kinds:** total (`sum`), separate entries (`count`), different days and different tasks. Completion needs *all* goals or *any* one goal.<br><br>**Badges:** earned at a goal value or on completion.<br><br>**Limits:** per entry and per day, plus how far back an entry can be dated. |
| **Rules versions** | Saving rules creates a new version. Each reader keeps the version they registered under. Only the master administrator can move everyone to the current version, and their progress is then recomputed. |
| **Registration** | **Option types:**<br>- Free: an individual option at $0.<br>- Individual paid: priced per reader.<br>- Family: a flat price for up to N readers.<br>- Organization seat block: bought online; a seat code is emailed after payment.<br><br>**Codes:** percent and amount promo codes, plus funded seat codes for an organization or a sponsor. Seats are reserved atomically, so a code is never oversubscribed. Abandoned checkouts release their seats.<br><br>**Payments:** the organization's own Stripe account, through Checkout and the existing signed webhook. |
| **Households** | The adult who registers gets a separate, limited account that uses no password: they sign in with an emailed link that works once. They manage their readers, log sessions, and see progress, session history, badges, completion and medal status. They can also download their data. |
| **Medals** | Inventory is set from the admin center, and every change needs a reason that is logged.<br><br>A medal is set aside automatically when a reader finishes. If stock runs out, the finisher waits in line and gets a medal oldest-first when stock is added.<br><br>Fulfillment moves through: waiting for stock → ready to send → shipped or picked up → delivered. The family is emailed when a medal ships, and a CSV export is available.<br><br>A medal that is already sent is never taken back. |
| **HubSpot** | A server-side queue upserts contacts by email, so HubSpot never gets duplicate contacts. Only the consenting **adult** is sent, never any reader data, and nothing is sent until that adult has confirmed their email. Leaving the box unticked never downgrades consent. Withdrawing consent cancels queued items and tells HubSpot. |
| **Admin center: Challenges tab** | **Setup:** dates, time zone, status and medal methods.<br>**Rules:** the no-code editor.<br>**Options and codes.**<br>**Medals.**<br>**Readers:** search and voiding an entry with a reason.<br>**Reports.** |
| **Reports** | **Revenue:** collected; sponsor commitments, reported separately and never counted as collected; and discounts.<br>**Participation:** by age band, weekly totals and averages.<br>**Completion:** the rate, overall and by age band.<br>**Organization and sponsor engagement.**<br>**Fulfillment and inventory.**<br>**Marketing consent and the HubSpot queue.** |

### Deliberately out of scope for the MVP

These items are left out:
- community feeds
- leaderboards
- messaging
- advanced gamification
- refunds through EventOS (use the Stripe dashboard)
- organization staff (non-WRTS) managing their own challenges
- invoicing for sponsors

### Suggested next phases

1. **Organization dashboard.** Seat-code holders, such as schools or libraries, see aggregate progress for their readers. They see totals only, with no names.
2. **Refund and cancellation flow.** A Stripe refund webhook marks orders `refunded` and releases seats.
3. **Ship-to-household labels.** Integrate a shipping provider for bulk label printing.
4. **Badge certificates.** A printable finisher certificate.
5. **More 4Ws templates.** Wellness distance, Wealth money-skills tasks, Work learning hours.

---

## 2. Database schema changes

**Migration:** `server/migrations/003_challenges.sql`. It is **additive only**: it creates new tables, and no existing table or row changes. It runs automatically at startup.

| Table | Purpose | Notes |
| --- | --- | --- |
| `challenges` | One per challenge | **Columns:** owning `organization_id` (whose Stripe and HubSpot are used), `slug`, `status`, `timezone`, registration window, challenge dates, current `rules_version`, `settings` JSON (medal methods and label), and `version` for optimistic locking.<br><br>**Statuses:** draft, published, closed, archived. |
| `challenge_rule_versions` | Immutable rules history | Primary key is (challenge, version). Readers point at a version. |
| `challenge_packages` | Registration options | **Kinds:** `individual`, `family` or `organization`.<br>**Other columns:** `price_cents`, `seats`, `includes_medal` and `active`.<br><br>Price and seats lock once anyone has registered with the option. |
| `challenge_codes` | Promo and seat codes | **Kinds:** `percent`, `amount` or `seat`.<br>**Other columns:** `max_uses`/`uses` (reserved atomically), `funding` (none, organization or sponsor), `funder_name`, `funded_amount_cents` (committed, not collected), `includes_medal` override, and `source_order_id` (for codes created by an organization purchase). |
| `households` | The registering adult | **Contact:** email (unique), name, ZIP and optional mailing address.<br>**Marketing consent:** with timestamp, source and withdrawal.<br>**Also:** `email_verified_at`, which is set when they first use a sign-in link, and the terms version and acceptance time. |
| `household_sessions` | Household sign-in sessions | Hashed tokens, 30 days. Separate from staff sessions. |
| `challenge_orders` | Each registration or seat purchase | **Kind:** `registration` or `seat_block`.<br>**Money:** subtotal, discount and total, plus `funding`.<br>**Status:** pending, paid, free, sponsored, failed or expired.<br>**Also:** `seats_reserved` and the Stripe session. |
| `challenge_participants` | Readers | **Holds:** display name (a first name or nickname) and age band (`under_13`, `13_17`, `adult`); guardian consent time and version; `rules_version`; `medal_included`; status (pending, active, completed or canceled) and `completed_at`.<br><br>**Not stored:** email, birth date or school. |
| `challenge_activities` | Logged sessions | Records the measurement, quantity or task, date and optional note.<br><br>Entries are **never deleted**: they are voided with who voided them and why. |
| `challenge_achievements` | Earned badges | Primary key is (reader, badge). Recomputed whenever entries change. |
| `challenge_inventory`, `challenge_inventory_log` | Medal stock | Tracks the total and the number allocated. Every change records the difference, the reason and the administrator. |
| `challenge_fulfillment` | One medal per finishing reader | **Fields:** status, method (mail or pickup), carrier, tracking and timestamps. |
| `hubspot_outbox` | HubSpot sync queue | `dedupe_key` is unique. Retries back off exponentially; the item fails after 8 tries. |

**Reuse.**
- Sign-in links use the existing `tokens` table (kind `household_login`).
- Email goes through the existing `email_outbox`.
- Changes are recorded in the existing `audit_log`.

**Rollback.** No production data is touched, so a rollback only needs a redeploy of the previous build; the new tables are simply unused. If someone ever needs to drop the tables, that is a destructive action, so the product owner must authorize it.

---

## 3. API

Every write call needs the existing CSRF protection: a same-origin `Origin` header and `X-Requested-With: eventos`.

### Public (`/api/public/challenges`), rate limited

| Method and path | Purpose |
| --- | --- |
| `GET /:slug` | Public view of a published or closed challenge: rules summary, active options, dates and medal methods. Contains **no reader data**. |
| `POST /:slug/quote` | Price for `{packageId, participants, code}`. Checks the code and its remaining seats. |
| `POST /:slug/register` | Registers. Request body:<br>- `packageId`<br>- `household {firstName, lastName, email, zip}`<br>- `isAdult: true`<br>- `participants [{displayName, ageBand}]`, or `organizationName` for seat blocks<br>- `guardianConsent` (required if any reader is under 18)<br>- `acceptTerms`<br>- `marketingConsent`<br>- `shipping?`<br>- `code?`<br><br>Responses:<br>- `201 {status: 'registered'}` when the total is $0.<br>- `201 {status: 'payment_required', checkoutUrl}` when payment is due.<br>- `409 household_exists` if the email already has an account. A sign-in link is emailed instead, and no readers are added. |

### Households (`/api/household`)

The household cookie is `eventos_household` (`HttpOnly; SameSite=Lax; Secure; Path=/api/household`).

| Method and path | Purpose |
| --- | --- |
| `POST /login` | Emails a sign-in link that works once for 30 minutes. The answer is identical whether or not the account exists. Limited to 5 links an hour per email. |
| `POST /session` | Exchanges the token for a session (`/my#login=…`). Confirms the email address. |
| `POST /logout` | Ends the session. |
| `GET /me` | Returns the household; each challenge with its readers, each reader's progress (`computeProgress` under their rules version), badges, medal status and the last 100 entries; and orders, including seat-code usage. |
| `POST /challenges/:slug/register` and `/quote` | Adds readers while signed in. |
| `POST /activities` | `{participantId, metric, quantity \| taskKey, date, note}`, validated against the rules, the challenge window, the challenge time zone, and the per-entry and per-day limits.<br><br>Returns progress, newly earned badges and `completedNow`. |
| `DELETE /activities/:id` | Voids the household's own entry, then recomputes progress and releases a medal that hasn't shipped. |
| `PATCH /profile` | Updates ZIP, mailing address and marketing consent. Opting in and withdrawing are both audited. |
| `PATCH /readers/:id` | Renames a reader. |
| `GET /export` | JSON download of everything EventOS holds for the household. |

### Admin (`/api/platform/challenges`)

These routes sit behind the existing admin-center gate: a platform administrator with two-step sign-in. Everyone else gets 404, and administrators without two-step get 403.

| Method and path | Purpose |
| --- | --- |
| `GET /`, `POST /` | List challenges; create one from a template or blank. New challenges start as drafts with no options, dates or stock. |
| `GET /:id`, `PATCH /:id` | Read and edit details. Uses optimistic `version` locking. |
| `PUT /:id/rules` | Saves a new rules version (validated) and returns any errors. Uses an optimistic `rulesVersion` check. |
| `POST /:id/rules/apply` | **Master only.** Moves readers to the current version and recomputes their progress. |
| `POST /:id/status` | Draft, published or closed. Publishing checks the rules, dates, at least one option, and that Stripe is connected if any option is paid. **Archiving or restoring is master only.** |
| `POST /:id/packages`, `PATCH /:id/packages/:pid` | Registration options. |
| `POST /:id/codes`, `PATCH /:id/codes/:cid` | Promo and seat codes. |
| `PUT /:id/inventory` | Sets the medal total; a reason is required. Allocates medals to waiting finishers. |
| `GET /:id/fulfillment`, `GET /:id/fulfillment.csv`, `PATCH /:id/fulfillment/:fid` | View, export and update fulfillment. Views and exports are audited. The CSV export blocks formula injection. |
| `GET /:id/participants?q=` | Lists readers with guardian contact details. Audited. |
| `GET /:id/participants/:pid/activities` | A reader's entries. Audited. |
| `POST /:id/activities/:aid/void` | Voids an entry; a reason is required. Audited. |
| `GET /:id/report` | Aggregates only: no names or contact details. |

### Stripe webhook

The existing `/api/webhooks/stripe/:orgId` endpoint now also handles Checkout sessions whose `metadata.kind` is `challenge_order`:
- Settles an order only when the webhook comes from the **owning organization's** account.
- Duplicate events are ignored (`webhook_events`).
- `completed`/`async_payment_succeeded` activates the order.
- `expired`/`async_payment_failed` releases the order's code seats.

---

## 4. Testing criteria

**Commands.** `npm test` runs the test files one at a time, because they share the test database. CI runs them with `REQUIRE_DB=1` on MySQL 8.

**Current results.** 89 tests pass:
- 62 existing tests
- 9 for the rules engine (`tests/challengeRules.test.js`)
- 18 for the challenge API (`tests/challenges.test.js`)

### Rules engine

- Reading Is a Flex 2027 completes only with **300 minutes and 10 sessions**:
  - 300 minutes in 5 sessions → not complete.
  - 10 sessions of 29 minutes → not complete.
  - 10 sessions of 30 minutes → complete.
- Entries are refused when:
  - the date is in the future
  - the date is beyond the backdating window
  - the date is before the start or after the end
  - the amount is below the minimum or above the maximum
  - the day's total exceeds the daily cap
  - the task is already done
- The other measurement types and goal kinds (distance, learning hours, tasks, different days) compute correctly.
- Invalid rules are refused with readable errors.
- Pricing covers individual (per reader), family (flat), percent and amount codes, and seat codes.
- Reader names refuse emails, phone numbers, full names and web addresses.

### API

- Admin routes return 404 to anonymous users, organization staff and households, and 403 to administrators without two-step sign-in.
- Templates create drafts with no prices, dates or stock. Drafts aren't public.
- Publishing is blocked until the requirements are met.
- Optimistic locking returns 409 on stale edits.
- **Youth safeguards:**
  - guardian consent is required for readers under 18
  - names that look like contact details are refused
  - an age band is required
  - the registrant must be an adult
  - terms must be accepted
  - family packages enforce their seat limit
- A registration with an existing email can't attach readers to that account.
- Sign-in links work once.
- The sign-in request answers the same way whether or not the account exists.
- Paid flow:
  - Checkout carries `metadata[kind]=challenge_order`.
  - A webhook from a different organization's account is ignored.
  - A valid webhook activates the order.
- Logging:
  - limits are enforced
  - a household can't log for another household's reader
  - completion and badges are computed
  - the medal waits for stock, then is allocated when stock is added
  - removing an entry un-completes the reader and returns the medal to stock
  - a shipped medal is never taken back
- Fulfillment:
  - status changes are validated
  - the shipping email is sent
  - the CSV blocks formula injection
  - views and exports are audited
- Codes:
  - discounts are applied
  - sponsor seats can't be oversubscribed
  - expired checkouts and the sweeper release reserved seats
- An organization seat block creates a seat code with N seats. The code is emailed, shown in the household dashboard, and its medal entitlement is inherited.
- HubSpot:
  - only confirmed, consenting adults are sent
  - upserts are by email
  - there are no reader names or age bands in the payload
  - custom properties are created
  - withdrawal cancels queued items and sends the withdrawal
  - an unticked box never changes consent
- Rules versions:
  - existing readers keep their version and new readers get the new one
  - apply is master-only and audited
- Reports contain no emails, reader names or guardian names.
- The public endpoint contains no reader data.
- Household export works.
- Closing a challenge stops registration. Archiving is master-only.

### Browser walkthrough

Run locally with Playwright on an isolated walkthrough database, which was deleted afterwards. It covered:
- Admin: sign-in with two-step, create from the template, set dates, add options and a sponsor code, open registration, set medal stock.
- Family on a phone (390 px wide): register two readers with a sponsor code, open the emailed link, log 10 sessions, and see completion, badges and "Medal: Earned · being prepared"; a 500-minute entry is refused with a clear message.
- Admin: reports and medal fulfillment.

Checks:
- Every form field has a label.
- No horizontal scrolling at phone width.
- No script errors.

---

## 5. Security and privacy considerations

**Separate identities.**
- Households are not EventOS staff accounts.
- Household cookies are scoped to `/api/household` and grant nothing else.
- Admin routes stay behind the existing two-step gate, and master-only actions stay master-only.

**No passwords for families.**
- Sign-in links work once, last 30 minutes (welcome links last 72 hours), and are stored as hashes.
- Each link sends at most one email, and email is capped at 5 links per hour.
- The token is in the URL fragment (`#login=`), so it never reaches server logs or `Referer` headers.

**Account takeover prevention.** Registering with an email that already has an account never adds readers to it. The owner gets a sign-in link instead.

**Consent integrity.** HubSpot sync waits until the email owner has used a sign-in link. That stops anyone opting a stranger into marketing.

**Youth safeguards and data minimization.**
- For readers, EventOS keeps only a first name or nickname and an age band.
- A guardian consent version and timestamp are recorded for each reader under 18.
- Readers are never sent to HubSpot.
- There are no public profiles, leaderboards or messaging.
- Notes are capped at 120 characters.
- Reports are aggregates only.
- Personal-data views and exports are audit-logged.

**Integrity.**
- Entries are voided, never deleted, with who voided them and why.
- Rules versions are immutable.
- Code seats and medal stock change inside transactions with conditional updates, so they can't oversubscribe.
- Webhooks are signature-verified, deduplicated and scoped to the owning organization.

**Secrets.**
- There are no new environment variables.
- Stripe and HubSpot credentials stay in the organization's encrypted integrations (AES-256-GCM with `APP_SECRET`), entered in the app.
- Nothing secret is in the code.

**Input handling.**
- Every query is parameterized.
- Every field has a length limit.
- Dates, time zones, slugs and codes are validated.
- CSV exports block formula injection.
- CSRF protection applies to every write.
- Rate limits cover registration, quotes, sign-in and logging.

**Accessibility.**
- Every form field is labelled.
- Progress bars have ARIA values.
- Results are announced through a live region.
- Layouts work at 390 px.
- Native date and number inputs.
- Existing color tokens with light and dark themes.

**Known limits to review.**
- The in-memory rate limiter is per process, which is fine on one Hostinger instance.
- Terms and privacy text for households (`wisdom-terms-2026-12`) and the guardian consent wording (`wisdom-guardian-2026-12`) need **legal review**, as with the existing `TERMS_VERSION`.
- If the challenge collects personal information online from children under 13, have counsel confirm the COPPA posture. The design keeps the parent as the account holder and collects no contact details from children.

---

## 6. Deployment checklist

### Before merging (product owner)

- [ ] Review the PR and the walkthrough screenshots. **Don't let anyone merge automatically into `epic-4ws-expansion`.**
- [ ] Legal review of the household terms and the guardian consent wording (versions above).
- [ ] Confirm the template's editable defaults:
  - minimum 5 minutes per session
  - maximum 240 minutes per session
  - maximum 600 minutes per day
  - entries can be dated up to 14 days back
  - the badge names

### Hostinger (hPanel)

- [ ] Add `MASTER_ADMIN_EMAIL=robert.rivers@werunthesestreetz.com` if it's still missing. The runtime log still reports it isn't set.
- [ ] Nothing else is new: migration 003 runs automatically on the first start after deploy, and it's additive.
- [ ] After deploy, check `/api/health`, then open `/c/reading-is-a-flex-2027`. It should say the challenge isn't available until it's published.

### In EventOS, signed in as the master administrator

1. Pick the organization that runs the challenge (normally WRTS's own). In that organization, open **Integrations** and connect:
   - **Stripe** with its live secret key and webhook signing secret. The webhook endpoint is `https://eventos.werunthesestreetz.com/api/webhooks/stripe/<org id>`, shown in the challenge's Setup tab. It needs the events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired`.
   - **HubSpot**, if you want contacts synced. The private-app token needs the `crm.objects.contacts.write` and `crm.schemas.contacts.write` scopes.
2. In **Admin center → Challenges → New challenge**, start from *Reading Is a Flex 2027* and choose that organization.
3. Under **Setup**, enter:
   - the real challenge dates
   - the registration window
   - the time zone
   - the contact email
   - the description
   - how medals are delivered (mail and/or pickup)
4. Under **Options and codes**, enter the real prices and seats. Create sponsor or organization seat codes with real names and commitments.
5. Under **Medals**, enter the real number of medals on hand, with the reason (for example, "Vendor shipment received").
6. Under **Setup**, choose **Open registration**.
7. Do one real low-value test purchase, refund it in Stripe, and confirm the order shows as paid in Reports.

### Things we didn't do

- We didn't invent prices, dates, medal quantities, sponsors or credentials.
- We added no sample accounts or sample data to production.

### Rollback

Redeploy the previous build. The new tables stay in the database unused. Nothing existing changed.
