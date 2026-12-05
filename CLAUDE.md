# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

---

## Commands

### Frontend (run from repo root)
```bash
npm run dev            # Vite dev server on :5173 (proxies /api → :3000)
npm run build          # vue-tsc type-check + Vite production build
npm run test           # Vitest (jsdom, runs once)
npm run test:watch     # Vitest watch mode
npm run lint           # ESLint with auto-fix
npm run format         # Prettier over src/**/*.{ts,vue,css}
npx vue-tsc --noEmit   # Type-check only (faster than full build)
```

### Backend (run from repo root)
```bash
npm run dev:server          # tsx watch (hot-reload) on :3000
npm run test:server         # Vitest (node env)
npm run build --workspace=server

# Prisma (run from repo root or server/)
npm run db:migrate --workspace=server   # create & apply migration
npm run db:push --workspace=server      # sync schema without migration file
npm run db:generate --workspace=server  # regenerate Prisma client after schema change
npm run db:studio --workspace=server    # visual DB browser
npm run db:seed --workspace=server
```

### Shared package (must rebuild after schema/type changes)
```bash
npm run build:shared   # tsc compile → packages/shared/dist/
```

### Run a single test file
```bash
npx vitest run src/stores/cvStore.test.ts
npx vitest run --workspace=server src/services/auth.service.test.ts
```

---

## Monorepo Layout

```
/                        ← frontend (Vue 3 / Vite / Pinia / Tailwind)
  src/
    types/cv.types.ts    ← frontend source of truth for CVData interfaces + migrations
    stores/              ← Pinia: cvStore, userStore, themeStore, coverLetterStore
    services/            ← storageService, apiClient, apiStorageService, atsFormatter
    composables/         ← useAutoSave, usePDFExport, useSubscription, useScrollReveal…
    views/               ← page-level components
    components/          ← ui/, builder/, home/, pricing/
    router/index.ts      ← route guards, session-restore gate, session-expiry listener
  packages/shared/       ← @resumark/shared: Zod schemas + TS type re-exports
    src/schemas/         ← cv.schema.ts, coverLetter.schema.ts, auth.schema.ts…
    src/types/           ← mirror of frontend types (keep in sync manually)
  server/                ← Express 5 API
    prisma/schema.prisma ← PostgreSQL via Prisma 7
    src/
      config/env.ts      ← Zod-parsed env vars; process.exit(1) on invalid config
      middleware/        ← authenticate, validate, rateLimiter, errorHandler
      routes/            ← auth, cv, coverLetter, billing, user, waitlist
      services/          ← business logic layer (called by controllers)
      controllers/       ← thin HTTP handlers
      utils/             ← jwt.ts, apiError.ts
```

---

## Critical Architecture Patterns

### Adding a new CVData field
Changes are required in **three places** — missing any one silently drops data:

1. **`src/types/cv.types.ts`** — add to the TypeScript interface + update `migrateCVData()` if existing stored documents won't have the field
2. **`packages/shared/src/types/cv.types.ts`** — mirror the interface change (kept in sync manually)
3. **`packages/shared/src/schemas/cv.schema.ts`** — add to the Zod schema

Then run `npm run build:shared` so the server picks up the new schema. Zod's `z.object()` **strips unknown keys** — if the Zod schema is missing a field, the `validate()` middleware silently discards it before any controller or Prisma JSONB write sees it.

### Storage delegate pattern
`DelegatingStorageService` (in `storageService.ts`) wraps either `LocalStorageService` (guests) or `ApiCVStorageService` (logged-in). `userStore` calls `setDelegate()` on login/logout. `cvStore` only ever calls `localStorageService.save/load/clear()` — it never knows which backend is active.

### Auto-save chain
`useAutoSave()` deep-watches `cvStore.cvData` with a 500ms debounce. It skips saves while `cvStore.loadingData` is true (prevents re-saving the just-loaded data). Both `/builder` and `HomeView` mount `useAutoSave()`.

### Authentication (RS256 JWT)
- **Access token**: in-memory only (`_accessToken` in `apiClient.ts`), never localStorage
- **Refresh token**: HttpOnly cookie, hashed in the `Token` table, checked against a Redis blacklist (`bl:{jti}`)
- `authenticate` middleware is strict (401 if absent); `authenticateOptional` never blocks
- On persistent 401s, `apiClient` dispatches `resumark:session-expired` — the router listener calls `userStore.clearLocalSession()` (not `logout()`) to avoid a second failing API call

**Remember me survives rotation.** The `Token` row carries `rememberMe Boolean @default(false)`.
`issueRefreshToken()` writes it, `refreshTokens()` reads it off the presented token and passes
it to the replacement, and `refreshHandler` sets `buildCookieOptions(rememberMe)` — mirroring
`loginHandler`. Access tokens expire every 15 min, so before this the *first* refresh reset both
the DB expiry and the cookie maxAge to the 7-day default and silently collapsed a 30-day session.

The flag is **stored, not inferred** from `expiresAt`: a stored intent survives a change to the
TTL constants, and it gives a sliding 30-day window (each refresh renews the full term) rather
than a hard 30-day cap from login. Pre-migration rows default to `false`, so an old session
degrades to 7 days — never silently extends.

### CV schema versioning
`CURRENT_VERSION = '1.5.0'` in `src/types/cv.types.ts`. `migrateCVData()` runs on every `loadFromStorage()`. Add a new `case` for each version bump; cases fall through to fill all migration steps.

Migration ladder:
- `1.0.0 → 1.1.0` — populate missing `meta.sectionOrder`
- `1.1.0 → 1.2.0` — introduce `languages` array (and append `'languages'` to `sectionOrder`)
- `1.2.0 → 1.3.0` — introduce `personal.jobTitleColor` (default `'accent'`)
- `1.3.0 → 1.4.0` — introduce `meta.educationInColumns` (default `false`; opt-in third column for Education in the Certifications/Languages row)
- `1.4.0 → 1.5.0` — introduce `personal.linkedinLabel` / `githubLabel` / `websiteLabel` (default `''`; empty means the templates derive the anchor text from the URL, as before)

`SectionKey` lives in `packages/shared/src/types/cv.types.ts` and is re-exported from the frontend types file — when adding a new section, update the union there first or the frontend's `SECTION_LABELS: Record<SectionKey, string>` will fail to type-check.

Migrations run **client-side only** — the server persists whatever the client sent. A frontend downgrade (deploying an older frontend after newer data exists) silently drops fields; gate any future schema removals with care.

### Account deletion & Stripe

`userService.deleteAccount(userId, password)` is **not** a bare `prisma.user.delete()`.
The local `Subscription` row cascades away with the user, but the subscription living at
Stripe does not — so the cancel runs **first**:

0. **Re-confirm the password.** `DELETE /user/me` carries `{ password }`, validated by
   `validate(DeleteAccountSchema)` from the shared package, and the service `bcrypt.compare`s
   it before anything else happens — a mismatch is `401 INVALID_CREDENTIALS` with no Stripe
   call and no delete. An access token alone is not authorisation for something irreversible;
   a forgotten open tab would otherwise be enough.
1. Look up the user's `Subscription`; if it has a `stripeSubscriptionId` and a billable
   status (`ACTIVE`, `PAST_DUE`, `TRIALING`, `INCOMPLETE`), call
   `stripeService.cancelSubscription(id)`.
2. **Failure policy** — when `STRIPE_SECRET_KEY` is set and the cancel throws, the delete
   is **aborted** with `502 SUBSCRIPTION_CANCEL_FAILED` so the user can retry rather than
   being left with a live charge on a deleted account. When Stripe is unconfigured there
   is no live billing to strand, so the failure is logged and the delete proceeds.
3. Only then `prisma.user.delete()` (cascades everything else).

The route uses `accountDeleteLimiter` (5/hour, keyed per user), **not** `apiWriteLimiter`:
the endpoint verifies a password, so a 60/min budget would make it a credential oracle, and
keeping it off the shared `write` bucket means failed delete attempts can't exhaust the
user's ordinary CV-save budget. Client-side, `userStore.deleteAccount(password)` sends the
body and calls `clearLocalSession()` on success — never `logout()`, since there is no account
left for `/auth/logout` to authenticate against.

`stripeService.cancelSubscription()` is wired for real Stripe but **no-ops with a structured
warning until `STRIPE_SECRET_KEY` is set** (`'skipped_unconfigured'`); a `resource_missing`
error from Stripe is `'already_gone'`, not a failure. The Stripe *customer* is deliberately
kept — deleting it would destroy invoice/tax history, and a customer with no subscription is
never charged.

### Stripe webhook idempotency

`handleWebhook()` runs **one interactive `prisma.$transaction` per event**, and the
`StripeEvent` idempotency row is written *inside* it, immediately before the state change:

```
$transaction:
  stripeEvent.findUnique  → already seen? throw DuplicateEventError (rolls back, returns silently)
  stripeEvent.create      → P2002 (racing delivery) → same DuplicateEventError
  applyWebhookEvent(tx, event)   ← all state writes go through `tx`
```

Recording the event outside the transaction is the bug this replaced: a handler that threw
left the event marked processed, so Stripe's retry hit the duplicate guard and no-op'd —
a paid `checkout.session.completed` could leave `plan` stuck on `FREE`.

**Rule: every write in `applyWebhookEvent` must use the passed `Prisma.TransactionClient`,
never the module-level `prisma`.** The unit tests booby-trap the root client so a bypass
fails loudly. Keep handler bodies short — an interactive transaction holds a connection and
defaults to a 5s timeout.

### PDF export: multi-page, never truncated

`usePDFExport` exports the CV in **full**, across as many pages as it takes. The old
one-page clamp in `normalizeForCapture` (`height = A4_HEIGHT_PX` + `overflow: hidden`) is
gone — it silently cut everything below page 1. What remains there is the box-shadow strip
(its bleed inflates the canvas) plus ancestor-transform neutralization.

Three constants, three jobs — do not swap them:

| Constant | Value | Used for |
|---|---|---|
| `A4_HEIGHT_PX` | `1122` | Layout: preview `min-height`, the "Page 1 ends" rule |
| `PDF_PAGE_HEIGHT_PX` | `1122.52` | The predicate: `willOverflow()` / `useCVOverflow` |
| `pageHeightFromCanvas()` | derived | Placing ATS text on the right page |

html2pdf splits at `floor(canvasWidth × 297/210)` **canvas** px. Measured: `canvasWidth`
is 1588, so a page is 2245 canvas px and a one-page CV renders 1588×2244 — a one-pixel
margin. That is why `A4_HEIGHT_PX` is 1122 and not 1123, and why the overflow predicate
compares against `PDF_PAGE_HEIGHT_PX`: for an integer `scrollHeight` that is exactly
"≥ 1123", which is unambiguously two pages. `useCVOverflow`'s old ±1 tolerance shifted it
to ≥ 1124 and let 1123 report "one page" in the UI while the PDF grew a 1-pixel page 2.

**Page breaks.** `pagebreak.avoid` targets `.cv-avoid-break`, carried by every repeated
entry (experience/education/project/certification/language item and every bullet `li`) in
all three templates. It is deliberately **not** on whole `<section>`s: the plugin only
skips elements taller than a page, so a 0.8-page Work Experience block would be pushed
down whole, stranding page 1. Break avoidance is enabled **only when the export is already
multi-page** — on a one-page CV a stray padding div would manufacture the second page the
whole design avoids.

**ATS text layer.** Geometry is measured on html2pdf's *clone*, inside its capture
container, after the pagebreak plugin has padded it — never on the live preview. The pads
shift the clone, so measuring the live DOM would drift every text run on page 2+. The
measurement happens in a `.get('container').then(…)` step between `toContainer()` and
`toPdf()`, because `toCanvas` removes the container from the document. Everything stays
inside one Worker chain (see the comment in the file for why breaking out corrupts page 1).

**The nudge is soft.** Overflow never blocks or trims an export. `useCVOverflow` exposes
`showNudge` (auto-clearing, and cleared outright when the user trims back to one page) and
`usePDFExport` exposes `overflowWarning`, which swaps the success toast for a "downloaded
as 2 pages, nothing was cut" note. The three former blocking `ConfirmModal`s in
BuilderView / CVPreviewModal / PublicCVView are gone.

### Zod validation middleware
`validate(schema)` replaces `req.body` with `result.data` (the Zod-parsed, stripped output). All API routes that accept a body use it.

---

## Design System

Defined in `src/assets/main.css`. CSS custom properties are the source of truth — Tailwind extends map to them.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#F6F2EA` | `#1A1916` | Page background |
| `--ink` | `#12110F` | `#F6F2EA` | Primary text |
| `--accent` | `#B8532A` | `#D97E4F` | Sienna — single accent color |
| `--muted` | ~`#7A766B` | darker | Secondary text |

**Typography rules:**
- `font-display` (Instrument Serif) — headlines only; use `accent-italic` for the one italic emphasis word per headline
- `font-sans` (DM Sans) — all UI chrome
- Inter — inside CV preview and PDF export only (inline styles, for html2canvas reliability)
- `mono-eyebrow` utility — JetBrains Mono, uppercase, `letter-spacing: 0.16em`; use for section eyebrows and labels

**Tailwind utilities to prefer:** `paper-card`, `btn-primary`, `btn-ghost`, `btn-accent`, `mono-eyebrow`, `accent-italic`, `font-display`, `tracking-editorial`

No gradients. No teal. No emoji. Sienna is the only accent.

---

## Environment Variables (server)

Required: `DATABASE_URL`, `JWT_PRIVATE_KEY_B64`, `JWT_PUBLIC_KEY_B64`

Optional (features degrade gracefully if absent):
- `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` — token blacklisting; falls back to in-process MemoryStore
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID_PRO_*` — billing returns 503 without them
- `RESEND_API_KEY` — email (password reset, verify) returns 503 without it

`env.ts` validates all vars at startup via Zod and calls `process.exit(1)` on failure.

---

## Rate Limiters

Five named limiters in `server/src/middleware/rateLimiter.ts`:
- `authLimiter` — 10 req / 15 min (login, register)
- `passwordResetLimiter` — 5 req / hr
- `refreshLimiter` — 30 req / min
- `apiWriteLimiter` — 60 req / min (CV save, cover letter save)
- `apiReadLimiter` — 120 req / min
- `waitlistLimiter` — 3 req / hr
- `accountDeleteLimiter` — 5 req / hr (account deletion; verifies a password *and* is
  irreversible, so it gets `authLimiter`-grade strictness rather than the write budget)

When `UPSTASH_REDIS_REST_URL` is configured, counters are shared via Redis; otherwise per-process MemoryStore.

---

## Plan / Feature Gating

`TEMPLATE_PLAN_MAP` and `ALLOWED_TEMPLATES_BY_PLAN` in `packages/shared/src/constants/plans.ts` control which templates each plan unlocks. `CV_LIMIT` caps how many CVs a FREE user can store. `useSubscription.ts` composable exposes the Pro features list and plan comparison data to the pricing UI.

`authorize` middleware (server) checks `req.user.plan` for plan-gated routes. `userStore.isPremium` gates Pro UI affordances on the frontend.
