# Tomato Live

Full-stack, concurrency-safe food ordering, real-location restaurant discovery, rider dispatch, real-time Google Maps tracking, verified payment webhooks, and AI tracking assistant platform.

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router v7, Axios, Lucide React, Google Maps Platform (`@vis.gl/react-google-maps` — Places API (New), Routes API, Geocoding API), Firebase Authentication
- **Backend**: Node.js 22, Express 4, TypeScript (`tsx`), Zod v4, Server-Sent Events (SSE), Firebase Admin SDK
- **Database**: Hosted Cloud SQL PostgreSQL with Drizzle ORM and Drizzle Kit
- **AI Support**: `@google/genai` Interactions API (configurable model via env, factual PostgreSQL fallback when disabled/unavailable)

## Architecture

```text
React 19 SPA (Vite + Tailwind v4 + Google Maps Platform + Firebase Auth)
        │  Authorization: Bearer <Firebase ID Token>
        │  HTTP JSON + Server-Sent Events (GET /api/orders/:id/track)
        ▼
Express 4 API Server (server.ts)
  ├─ Strict CORS allowlist, security headers, X-Request-Id, JSON request logs
  ├─ Bounded TTL cache for public catalog (/api/restaurants, /api/riders)
  ├─ Payment Webhook (express.raw + HMAC-SHA256 verification before JSON parser)
  ├─ Order Lifecycle, Concierge Nearby Booking (/api/orders/nearby), Dispatch Queue & Rider GPS APIs
  ├─ AI Tracking Assistant (POST /api/ai/track/ask)
  └─ Embedded Async Dispatch Worker (optional standalone: npm run worker:dispatch)
        │
        ▼
Hosted Cloud SQL PostgreSQL (Drizzle ORM)
  ├─ 15 relational tables + CHECK constraints + partial unique indexes
  └─ Transactions with SELECT ... FOR UPDATE [SKIP LOCKED]
```

## Restaurant Discovery & Currency Model

- **Nearby Restaurants (Default Tab on `/restaurants`)**: Uses Google Maps Places API (New) to display only commercial restaurants around the user's selected location (excluding temples, canteens, hostels, halls, hospitals, schools, and stores via both `excludedTypes` and client-side filtering). Because Google Places does not supply live dish menus, items use cuisine-matched **expected menus** and custom item entry priced in **INR (`₹`)** with a `₹39` delivery fee. Orders placed through `POST /api/orders/nearby` store transactional non-listed pickup records (`isActive: false`, `slug: pickup-<placeId>`) and record `currency: 'INR'` on the payment row.
- **Partner Kitchens Tab (`/restaurants?tab=partners`)**: Displays the live PostgreSQL-managed kitchens returned by `GET /api/restaurants`, backed by real database menus, kitchen order acceptance, and rider dispatch.
- **Unified INR UI Formatting**: All customer, cart, checkout, order history, kitchen, and rider views format currency consistently in INR (`₹`) via `formatInr()`.
- **High-Accuracy Location Selection**: `useLocationContext()` uses fresh high-accuracy `watchPosition` refinement (`maximumAge: 0`, settling immediately at `≤50m` or refining briefly up to `5s`) and Google Geocoding reverse lookup to populate street, area, city, and PIN code, displaying accuracy (`±m`) and guiding users to search by street/landmark if a device only returns coarse network coordinates.

## Dispatch Algorithm

1. When an order moves to `READY`, an `order_dispatch_events` row (`RIDER_DISPATCH_REQUESTED`) is inserted atomically with `ON CONFLICT DO NOTHING` (unique per order + event type).
2. Workers claim ready events using `SELECT ... FOR UPDATE SKIP LOCKED` and recover stale locks after `DEFAULT_STALE_LOCK_MS` (`30s`).
3. Eligible online riders (`is_online = true`, `availability_status = 'available'`, `current_active_orders < max_active_orders`, valid GPS coordinates within `DISPATCH_SEARCH_RADIUS_KM`, not previously offered/rejected) are ranked by:
   - **Offer headroom first**: riders with `current_active_orders + pending_offers_count < max_active_orders` are prioritized over saturated riders so hotspot bursts do not starve orders.
   - **Nearest Haversine distance** to the restaurant.
   - **Lowest combined load** (`current_active_orders + pending_offers_count`), then deterministic ID tie-break.
4. A single active pending offer is created per order (`uq_pending_offer_per_order`) with a TTL (`DISPATCH_OFFER_TTL_SECONDS`, default `30s`) and deterministic distance-based payout (`4.00 + 1.25/km` numeric formula preserved for compatibility with automated tests).
5. Rejected or expired offers atomically re-queue the dispatch job with exponential backoff (`min(60, 2^(attempt-1) * 2)` seconds) up to `5` attempts.

## Concurrency Protection

- **Transactions & Consistent Lock Order**: Offer acceptance always locks rows in the fixed order `orders → rider_profiles → rider_offers → order_dispatch_events` inside `db.transaction()` to prevent deadlocks.
- **Row-Level Locking**: `SELECT ... FOR UPDATE` serializes competing offer acceptances on the same order and concurrent assignments against the same rider's capacity. `SKIP LOCKED` allows multiple workers to drain the dispatch queue safely without double-claiming.
- **Atomic Conditional Updates**: Order assignment, rider load increment, and offer status transitions verify expected preconditions in SQL `WHERE` clauses.
- **Database Constraints**:
  - `uq_orders_customer_idempotency` — prevents duplicate orders on retried `Idempotency-Key` requests.
  - `uq_dispatch_event_per_order_type` — prevents duplicate dispatch jobs per order.
  - `uq_accepted_offer_per_order` / `uq_pending_offer_per_order` — enforces at most one accepted or pending offer per order.
  - `uq_webhook_provider_event_id` — guarantees idempotent webhook processing.
  - `chk_order_payment_paid_requires_timestamp` — prevents marking an order `paid` without `paid_at`.
- **Idempotency Request Hashing**: Replaying `POST /api/orders` or `POST /api/orders/nearby` with the same `Idempotency-Key` returns the original order (`200` with `Idempotent-Replay: true`).

## Environment Setup

Copy `.env.example` to `.env` and fill in values (never commit `.env`):

```bash
cp .env.example .env
```

Required production variables:
- `NODE_ENV=production`, `PORT=3000`, `APP_URL`, `CORS_ALLOWED_ORIGINS`
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` (and `SQL_ADMIN_USER`/`SQL_ADMIN_PASSWORD` for Drizzle Kit)
- `FIREBASE_PROJECT_ID`, `INITIAL_ADMIN_EMAIL`
- `VITE_GOOGLE_MAPS_API_KEY` (restricted to your app origins; required for live Maps, Places Autocomplete, Nearby Search, Routes, and Geocoding)
- `PAYMENT_WEBHOOK_SECRET` (required in production; `/api/payments/webhook` fails closed without it)
- `EVAL_API_SECRET` (optional, ≥ 16 chars, protects `POST /api/eval/actors` alongside `ADMIN` Firebase auth)
- `AI_PROVIDER` (`gemini` or `disabled`), `AI_MODEL`, `GEMINI_API_KEY`

## Local Development & Deployment Commands

```bash
# Install dependencies
npm install

# Run full-stack app (Express API + Vite middleware on port 3000)
npm run dev

# Type-check and build frontend bundle
npm run lint
npm run build

# Run production server (serves dist/ + /api/* on port 3000)
NODE_ENV=production npm start

# Optional standalone dispatch worker
npm run worker:dispatch

# Generate a signed payment webhook payload for local testing
npm run webhook:sign -- --order-id <ORDER_UUID> --amount-cents 21900 --currency INR
```

### Drizzle Migrations

- Drizzle Kit config: `src/db/drizzle.config.ts`
- Migrations in `drizzle/`:
  - `0000_order_management.sql` – `0005_payment_webhook_order_status.sql`
- All 15 tables in `public`, `chk_order_payment_paid_requires_timestamp`, and all 12 `uq_*` unique indexes are present on Cloud SQL PostgreSQL.

## API Reference

Full machine-readable OpenAPI 3.0.3 spec is served at **`GET /api/openapi.json`**.

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/orders` | Firebase Bearer | Create partner kitchen order with server-computed pricing and optional `Idempotency-Key` |
| `POST /api/orders/nearby` | Firebase Bearer | Create INR concierge pickup order for a real Google Places restaurant (`currency: 'INR'`) |
| `POST /api/location/activate` | Firebase Bearer | Position standby partner riders near the user's selected coordinates |
| `GET /api/orders/:id` | Firebase Bearer (owner/restaurant/rider/admin) | Fetch order receipt, payment, timeline, rider, and latest location |
| `POST /api/orders/:id/status` | Firebase Bearer (role-gated) | Transition status along valid lifecycle states |
| `POST /api/orders/:id/mark-received` | Firebase Bearer (owner customer or admin) | Confirm delivery receipt (`PICKED_UP → DELIVERED`) |
| `GET /api/orders/:id/track` | Firebase Bearer (owner/restaurant/rider/admin) | Express SSE live tracking stream (`?format=json` for snapshot) |
| `POST /api/riders/:id/location` | Firebase Bearer (owner rider or admin) | Record real GPS coordinates for a rider |
| `GET /api/riders/:id/offers` | Firebase Bearer (owner rider or admin) | List pending dispatch offers |
| `POST /api/riders/:id/offers/:offerId/accept` | Firebase Bearer (owner rider or admin) | Atomically accept a pending offer with capacity checks |
| `POST /api/payments/webhook` | HMAC-SHA256 (`X-Webhook-Signature`) | Verify raw request body and process payment events idempotently |
| `POST /api/ai/track/ask` | Firebase Bearer (customer owner or admin) | Grounded AI tracking assistant with factual PostgreSQL fallback |
| `POST /api/eval/actors` | `ADMIN` Bearer or `X-Eval-Secret` | Lookup seeded eval actors or seed an isolated fixture |

## Automated Testing

Run all suites with Node's built-in test runner via `tsx`:

```bash
npx tsx --test tests/auth.test.ts tests/restaurant.test.ts tests/order.test.ts tests/rider.test.ts
npx tsx --test tests/dispatch.test.ts tests/tracking.test.ts tests/tracking-ai.test.ts tests/payment-webhook.test.ts
npx tsx --test tests/concurrency.integration.test.ts
npx tsx --test tests/qa-frontend-and-api.test.ts
```

## Actual Load-Testing & Performance Results

Load test (`scripts/load-test.ts`) simulated **200 `READY` orders across 5 kitchens, 100 moving riders, 200 GPS pings, 6 concurrent dispatch workers, and 225 offer accepts (including 25 duplicate races)**:

| Metric | Before Headroom Fix | After Headroom Fix |
| --- | --- | --- |
| Dispatched orders | 44 / 200 | **193 / 200** |
| Remaining `AWAITING_RESPONSE` | 4 | 7 |
| Busy/expired rejections | 152 | **1** |
| Duplicate assignments | 0 | **0** |
| Rider capacity violations | 0 | **0** |
| Failed dispatch jobs | 0 | **0** |

## Production Notes & Remaining External Integrations

- **Unified Express Server**: `npm run build` outputs the React SPA to `dist/`, and `NODE_ENV=production npm start` serves both `/api/*` and the built SPA with fallback routing on `0.0.0.0:$PORT`.
- **Standalone Worker**: Optionally run `npm run worker:dispatch` as a separate process with `DISABLE_EMBEDDED_DISPATCH_WORKER=true` on the web service.
- **CORS & Security**: Set `APP_URL` and `CORS_ALLOWED_ORIGINS` (comma-separated origins) in production. No wildcard `*` is ever emitted on authenticated routes. `firebase-applet-config.json` contains only the scoped public Firebase Web SDK configuration; all private credentials stay in server-side environment variables.
- **External Commercial Dependencies**: Checkout currently verifies orders through the HMAC-SHA256 webhook pipeline using simulated payment intents (`POST /api/payments/mock/intents`) rather than a live Razorpay/Stripe merchant SDK, and un-onboarded nearby restaurants display cuisine-matched expected menus. Swap in live merchant credentials and partner-confirmed menus when onboarding real commercial restaurants.

## Production Checklist

- [x] Google Maps Platform integrated (Places API (New), Routes API, Geocoding API); unused Leaflet packages removed
- [x] Nearby real commercial restaurants (default) + Partner Kitchens tab (`/restaurants?tab=partners`)
- [x] Unified INR (`₹`) UI formatting and per-order ISO currency recording (`INR` on nearby concierge orders, `USD` default preserved for legacy contract tests)
- [x] All required challenge endpoints + nearby booking, location activation, and receipt confirmation documented in `/api/openapi.json`
- [x] High-accuracy GPS watch refinement + reverse geocoding + accuracy readout
- [x] Strict CORS allowlist, security headers, `X-Request-Id`, HMAC-SHA256 fail-closed webhooks, and zero committed secrets
- [ ] **Owner action**: Set production environment secrets (`PAYMENT_WEBHOOK_SECRET`, `CORS_ALLOWED_ORIGINS`, `VITE_GOOGLE_MAPS_API_KEY`, `GEMINI_API_KEY`, and `EVAL_API_SECRET` if using eval endpoints) and restrict your Google Maps API key to your deployed origins
