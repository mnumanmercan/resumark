# Issue — CV data not populating on Dashboard/Builder after navigation or first login

## Symptom

Sometimes, when navigating from the home page to the builder, or right after logging
in for the first time, the Dashboard or Builder showed an empty CV even though the user
had already filled one out. A hard page refresh made the data appear.

## Root cause

CV loading was driven entirely by per-view `onMounted` hooks guarded by a sticky
`cvStore.isLoaded` flag, with **no reactive link to the auth / storage-delegate state**.
The store reads through a `DelegatingStorageService` whose delegate defaults to
**local** storage and is swapped to **cloud** only inside `userStore._applyUser()`
(login / register / session-restore).

Two compounding defects followed from that:

1. **Sticky `isLoaded` survived the local → cloud swap.** A guest/boot load set
   `isLoaded = true` against the *local* backend. When the delegate later swapped to
   cloud, nothing reset `isLoaded` and nothing re-loaded — so `if (!cvStore.isLoaded)`
   in BuilderView/HomeView skipped the cloud read, leaving the form blank.

2. **Public routes raced the async delegate swap.** `/` and `/builder` don't wait on
   `isSessionRestored`, so their cold load ran against the still-local delegate before
   `restoreSession()` (two network round-trips) wired up cloud storage — intermittently
   reading the wrong backend. (`/dashboard`, `/cover-letter` are `requiresAuth`, so
   their guard already waited — which is why refresh "fixed" it.)

## Fix (solutions A + B)

- **A — reload on every delegate swap.** Added `userStore._reloadActiveCV()`, which
  clears `cvStore.isLoaded` and re-reads from the now-active backend. It is called after
  the delegate swap in `loginWithCredentials`, `register`, `restoreSession` (when
  logged in), and `clearLocalSession`.
- **B — wait for the in-flight session probe before reading.** `restoreSession()` now
  memoizes its promise and exposes `ensureSessionRestored()`; `cvStore.loadFromStorage()`
  awaits it before reading, so public-route cold loads read from the correct backend.
  The restore-path reload in A runs *after* `isSessionRestored` flips, so it can't
  deadlock awaiting its own probe.

## Files touched

- `src/stores/userStore.ts` — `_reloadActiveCV()`, memoized `restoreSession()`,
  `ensureSessionRestored()`, reload calls on auth-state changes.
- `src/stores/cvStore.ts` — `loadFromStorage()` awaits `ensureSessionRestored()`.

## Verification

`npx vue-tsc --noEmit` clean; full Vitest suite passes (22/22).

---

# Issue — Deleting an account left the Stripe subscription billing the card

## Symptom

A Pro user who deleted their account kept getting charged. Their `Subscription` row was
gone along with everything else, and they had no account left to log into, no billing
portal to reach, and no way to stop the payments themselves.

## Root cause

`server/src/services/user.service.ts → deleteAccount()` was a single
`prisma.user.delete({ where: { id: userId } })`. Everything related cascades away via
`onDelete: Cascade` — including the `Subscription` row that holds the
`stripeSubscriptionId`. But the subscription itself lives at **Stripe**, and nothing ever
told Stripe to stop. Deleting the row destroyed the only pointer to the live subscription,
so the charge became invisible to us as well as unstoppable by the user.

## Fix

- New `stripeService.cancelSubscription(stripeSubscriptionId)` — calls
  `subscriptions.cancel` via the SDK. It is wired for real Stripe but **no-ops with a
  structured warning while `STRIPE_SECRET_KEY` is unset** (billing isn't provisioned yet),
  and treats Stripe's `resource_missing` as already-canceled rather than an error.
- `deleteAccount()` now looks up the subscription and cancels a billable one
  (`ACTIVE` / `PAST_DUE` / `TRIALING` / `INCOMPLETE`) **before** deleting the user.
- Failure policy: with Stripe configured, a failed cancel **aborts** the deletion with
  `502 SUBSCRIPTION_CANCEL_FAILED` — a retryable "try again in a few minutes" is better
  than an uncancellable charge. With Stripe unconfigured there's no live billing to
  strand, so the failure is logged and the delete proceeds.
- The Stripe customer record is intentionally left alone: deleting it would wipe
  invoice/tax history, and a customer with no subscription is never billed.

## Files touched

- `server/src/services/stripe.service.ts` — `isStripeConfigured()`,
  `CancelSubscriptionResult`, `cancelSubscription()`.
- `server/src/services/user.service.ts` — cancel-then-delete flow + failure policy.
- `server/src/services/user.service.test.ts` — new.
- `server/src/services/stripe.service.test.ts` — `cancelSubscription` coverage.

## Verification

`tsc` (server build) clean; `vue-tsc --noEmit` clean; server Vitest 96/96 across 13 files;
`npm run lint` 0 errors.

---

# Issue — A successful Stripe payment could leave the account on the FREE plan

## Symptom

Rare, but unrecoverable when it happened: a user completed checkout, Stripe charged the
card, and the account stayed on `FREE`. Re-triggering the webhook from the Stripe dashboard
changed nothing — every redelivery was accepted and ignored.

## Root cause

`server/src/services/stripe.service.ts → handleWebhook()` recorded the `StripeEvent`
idempotency row **before** the state-mutation `switch`, and **outside** the transaction that
applied it:

```ts
await prisma.stripeEvent.create({ data: { id: event.id, ... } })   // committed immediately
switch (event.type) { /* ... the writes that actually matter ... */ }
```

If anything in the switch threw — a deadlock, a connection blip, a transient Prisma error —
the marker was already committed. Stripe's retry (it retries for up to 3 days) then hit the
`P2002` duplicate guard and returned silently. The event was permanently marked processed
without its state change ever having been applied.

## Fix

- `stripeEvent.findUnique` + `stripeEvent.create` + the state change now run in **one
  `prisma.$transaction`**. A throw anywhere rolls the marker back with the writes, so the
  next redelivery is a genuine second attempt.
- The state-mutation switch moved into `applyWebhookEvent(tx, event)`, which takes the
  transaction client — the two handlers that previously opened their own nested
  `$transaction` now share the outer one.
- The duplicate fast path is preserved and now runs inside the transaction: a pre-check
  short-circuits the common case cleanly (a failed statement would otherwise poison the
  transaction), and a `P2002` on insert still catches two deliveries racing. Both raise a
  private `DuplicateEventError`, which `handleWebhook` turns back into a silent success.
- The `asValidUserId` metadata guard and all five event cases are unchanged.

## Files touched

- `server/src/services/stripe.service.ts` — transactional `handleWebhook`,
  `applyWebhookEvent(tx, event)`, `DuplicateEventError`.
- `server/src/services/stripe.service.test.ts` — rewritten Prisma mock with real
  commit/rollback semantics; the root client is booby-trapped so any write that bypasses
  the transaction fails the suite.

## Verification

`tsc` (server build) clean; `vue-tsc --noEmit` clean; server Vitest 103/103 across 13 files;
`npm run lint` 0 errors. The new tests were confirmed to **fail** against the pre-fix
implementation and pass against the fix.

---

# Issue — Anything past page 1 was silently cut out of the exported PDF

## Symptom

A CV that ran onto a second page exported as a single page with the overflow simply gone —
no warning in the file, no marker, just missing content. The builder did warn first, but
only via a modal that offered "Download page 1" as the way forward: the user's only real
options were to cut their own CV down or ship a truncated one.

## Root cause

`src/composables/usePDFExport.ts → normalizeForCapture()` clamped the preview element to
exactly one A4 page before capture:

```ts
element.style.height = `${A4_HEIGHT_PX}px`
element.style.overflow = 'hidden'
```

html2canvas therefore never saw anything below 1122 px. Multi-page had been disabled as a
temporary workaround for a "1-pixel second page" bug — html2pdf splits the canvas at
`floor(canvasWidth × 297/210)` canvas px, and a preview one pixel too tall pushed
`Math.ceil(pxFullHeight / pxPageHeight)` to 2, producing a blank sliver page. Clamping
fixed the sliver by throwing away the content.

## Fix

- **The clamp is gone.** `normalizeForCapture` now only strips the box-shadow. The element
  keeps its natural height and every page of it is exported.
- **The sliver is solved with arithmetic, not truncation.** `A4_HEIGHT_PX` (1122) stays the
  *layout* constant; the new `PDF_PAGE_HEIGHT_PX` (1122.52 — 297 mm at 96 dpi) is the
  *predicate* constant. For an integer `scrollHeight` "> 1122.52" is exactly "≥ 1123",
  which is unambiguously two pages. `useCVOverflow`'s ±1 tolerance — which had shifted the
  threshold to ≥ 1124 and let a 1123 px CV read as one page while the PDF gained a sliver —
  is removed.
- **Page-break avoidance.** `pagebreak.avoid` targets a new `.cv-avoid-break` hook on every
  repeated entry and bullet across all three templates, so entries are never sliced through
  the middle. It is enabled only for an already-multi-page export, so a one-page CV cannot
  be padded into two.
- **The ATS text layer follows the clone.** Text geometry is now measured on html2pdf's
  capture container after the pagebreak plugin has padded it, instead of on the live
  preview, and the page height is re-derived from the canvas html2pdf actually produced.
  Without this every text run on page 2+ would drift down by the height of the padding
  inserted above it.
- **The nudge replaced the gate.** The three blocking "Download page 1" confirmation modals
  are gone. The builder shows a soft, self-clearing toast the moment the CV spills onto a
  second page, and after a multi-page export the success toast is replaced by "Downloaded
  as 2 pages — nothing was cut off." Both locales added; the "Exceeds one page" badge is
  now "Flows onto page 2".

## Files touched

- `src/composables/usePDFExport.ts` — clamp removed, pagebreak options, clone-based ATS
  measurement, canvas-derived page height.
- `src/composables/useCVOverflow.ts` — exact threshold, `showNudge` / `dismissNudge`.
- `src/constants/layout.ts` — `PDF_PAGE_HEIGHT_PX`.
- `src/components/templates/*/sections/*.vue` (18 files) — `.cv-avoid-break` hooks.
- `src/views/BuilderView.vue`, `src/components/preview/CVPreviewModal.vue`,
  `src/views/PublicCVView.vue` — blocking modal → non-blocking toasts.
- `src/i18n/en.ts`, `src/i18n/tr.ts`, `src/i18n/index.ts` — nudge copy.
- `src/composables/useCVOverflow.test.ts`, `src/composables/usePDFExport.test.ts`.

## Verification

`vue-tsc --noEmit` clean; frontend Vitest 130/130; `npm run lint` 0 errors.

Exports were also driven end-to-end in a real headless Chrome against the dev server and
the resulting PDFs inspected:

| Case | preview height | pages | page images | ATS text runs |
|---|---|---|---|---|
| One-page CV | 1122 px | **1** (`/Count 1`) | 1588×2244 | 28, all `3 Tr` (invisible) |
| Overflowing CV | 1313 px | **2** (`/Count 2`) | 1588×2245 + 1588×521 | 64 on p1, 13 on p2 |

Page 1 of the two-page export ends on the last bullet of experience entry 6 and page 2
opens on the *title* of entry 7 — the entry was moved whole rather than sliced — with its
invisible text placed 3.5 mm from the top of page 2. Nothing was cut.

---

# Issue — "Remember me" quietly expired after 7 days instead of 30

## Symptom

Ticking "Remember me" at login was supposed to keep the session alive for 30 days. In
practice users were signed out after a week, on their own device, with the box ticked.

## Root cause

Login did the right thing: `login()` passed `rememberMe` into `issueRefreshToken`, which set a
30-day `expiresAt`, and `loginHandler` set a matching 30-day cookie via
`buildCookieOptions(remember)`.

Rotation then threw the choice away. Access tokens live 15 minutes, so `POST /auth/refresh`
runs constantly, and it had no idea the session was a remembered one:

```ts
// auth.service.ts → refreshTokens()
const newRefreshTokenRaw = await issueRefreshToken(user.id, tx)   // remember defaults to false

// auth.controller.ts → refreshHandler
res.cookie(REFRESH_COOKIE_NAME, newRefreshTokenRaw, COOKIE_OPTIONS)  // hard-coded 7 days
```

The **first** refresh — minutes after logging in — replaced the 30-day token with a 7-day one
and re-issued a 7-day cookie. Both halves had to be wrong for the symptom to appear, and both
were.

## Fix

- New `rememberMe Boolean @default(false)` on the `Token` model
  (migration `20260911202146_add_token_remember_me`; a single non-destructive
  `ALTER TABLE ... ADD COLUMN`).
- `issueRefreshToken()` persists the flag; `refreshTokens()` reads it off the presented token,
  passes it to the replacement token, and returns it; `refreshHandler` sets
  `buildCookieOptions(rememberMe)` so the cookie TTL matches the row's expiry.
- **Why store rather than derive** from `expiresAt`: a stored intent can't be misread if the TTL
  constants ever change, and it yields a *sliding* 30-day window (each refresh renews the full
  term), which is what "remember me on this device" means to a user. Deriving the remaining
  lifetime would instead impose a hard 30-day cap from login and log an active user out mid-use.
  Rows written before the column existed default to `false`, so old sessions degrade to 7 days
  and can never silently extend.

## Files touched

- `server/prisma/schema.prisma` + `prisma/migrations/20260911202146_add_token_remember_me/`
- `server/src/services/auth.service.ts` — persist + carry the flag, return it.
- `server/src/controllers/auth.controller.ts` — cookie maxAge follows the rotated token.
- `server/src/services/auth.service.test.ts` — rotation TTL tests.
- `server/src/controllers/auth.controller.test.ts` — new; pins the cookie maxAge.

## Verification

`tsc` (server build) clean; `vue-tsc --noEmit` clean; server Vitest 110/110 across 14 files;
`npm run lint` 0 errors. The new tests were confirmed to fail against the pre-fix rotation —
`expected 6.999999988425926 to be greater than 29`, the 30-day session collapsing to 7.

---

# Issue — One authenticated request could delete an entire account

## Symptom

`DELETE /user/me` destroyed the account and everything in it — every CV, every cover letter,
every session, and (since the Stripe fix) the subscription — on a single authenticated call.
No re-confirmation, no rate limit. A forgotten open tab on a shared machine, or any XSS/CSRF
foothold that could reach the endpoint once, was enough to wipe someone's work irreversibly.

## Root cause

The route was `router.delete('/me', deleteMe)` — `authenticate` and nothing else. The
controller passed straight through to `userService.deleteAccount(req.user!.sub)`, which took
no other input and had nothing to check. A 15-minute access token was the entire authorisation
for a permanent, unrecoverable action.

## Fix

- **Re-confirm the current password.** New `DeleteAccountSchema` (`{ password }`) in
  `@resumark/shared`, applied on the route through the standard `validate()` middleware.
  `userService.deleteAccount(userId, password)` now `bcrypt.compare`s it **before** anything
  destructive — before the Stripe cancel, before the delete — and throws
  `401 INVALID_CREDENTIALS` on a mismatch, reusing `login`'s generic message so the response
  carries no account-state signal.
  The schema is `min(1)`, deliberately *not* `RegisterSchema`'s `min(8)`: this verifies an
  existing password, and applying the strength rule would leave a user whose password predates
  it unable to delete their own account.
- **A dedicated limiter.** `accountDeleteLimiter` — 5/hour, keyed per user, modelled on
  `passwordResetLimiter`. `apiWriteLimiter` (60/min) was the wrong tool twice over: it turns a
  password-verifying endpoint into a credential oracle, and a burst of failed delete attempts
  would eat the user's CV-save budget from the same bucket.
- **Client plumbing.** `apiClient.delete` accepts an optional body (omitting it is unchanged
  behaviour), and `userStore.deleteAccount(password)` sends it, clearing the local session on
  success via `clearLocalSession()` rather than `logout()` — there is no account left to
  authenticate a logout against. i18n copy added for both locales, including distinct strings
  for the wrong-password, rate-limited and subscription-cancel-failed cases.

## Files touched

- `packages/shared/src/schemas/auth.schema.ts`, `packages/shared/src/index.ts` — new schema
  (shared package rebuilt).
- `server/src/middleware/rateLimiter.ts` — `accountDeleteLimiter`.
- `server/src/routes/user.routes.ts` — limiter + `validate(DeleteAccountSchema)`.
- `server/src/controllers/user.controller.ts`, `server/src/services/user.service.ts`.
- `src/services/apiClient.ts`, `src/stores/userStore.ts`, `src/i18n/{en,tr,index}.ts`.
- `server/tests/authSchemas.test.ts`, `server/src/services/user.service.test.ts`,
  `src/stores/userStore.deleteAccount.test.ts`.

## Not done

There is **no account-deletion UI anywhere in the app** — no settings or profile view exists,
and nothing called `DELETE /user/me`. The endpoint, the store action and the copy are ready;
the surface that triggers them still has to be built.

## Verification

`tsc` (server build) clean; `vue-tsc --noEmit` clean; server Vitest 120/120 across 15 files;
frontend Vitest 134/134 across 15 files; `npm run lint` 0 errors.

