# Tomato Live

Full-stack, concurrency-safe food ordering, rider dispatch, real-time tracking, verified payment webhook, and AI tracking assistant platform.

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, React Router v7, Axios, Lucide React, Leaflet + OpenStreetMap, Firebase Authentication
- **Backend**: Node.js 22, Express 4, TypeScript (`tsx`), Zod v4, Server-Sent Events (SSE), Firebase Admin SDK
- **Database**: Hosted Cloud SQL PostgreSQL with Drizzle ORM and Drizzle Kit
- **AI Support**: `@google/genai` Interactions API (configurable model via env, factual PostgreSQL fallback when disabled/unavailable)

## Architecture

```text
React 19 SPA (Vite + Tailwind v4 + Leaflet + Firebase Auth)
        │  Authorization: Bearer <Firebase ID Token>
        │  HTTP JSON + Server-Sent Events (GET /api/orders/:id/track)
        ▼
Express 4 API Server (server.ts)
  ├─ Strict CORS allowlist, security headers, X-Request-Id, JSON request logs
  ├─ Bounded TTL cache for public catalog (/api/restaurants, /api/riders)
  ├─ Payment Webhook (express.raw + HMAC-SHA256 verification before JSON parser)
  ├─ Order Lifecycle, Dispatch Queue & Rider GPS APIs
  ├─ AI Tracking Assistant (POST /api/ai/track/ask)
  └─ Embedded Async Dispatch Worker (optional standalone: npm run worker:dispatch)
        │
        ▼
Hosted Cloud SQL PostgreSQL (Drizzle ORM)
  ├─ 15 relational tables + CHECK constraints + partial unique indexes
  └─ Transactions with SELECT ... FOR UPDATE [SKIP LOCKED]
```

## Dispatch Algorithm

1. When an order moves to `READY`, an `order_dispatch_events` row (`RIDER_DISPATCH_REQUESTED`) is inserted atomically with `ON CONFLICT DO NOTHING` (unique per order + event type).
2. Workers claim ready events using `SELECT ... FOR UPDATE SKIP LOCKED` and recover stale locks after `DEFAULT_STALE_LOCK_MS` (`30s`).
3. Eligible online riders (`is_online = true`, `availability_status = 'available'`, `current_active_orders < max_active_orders`, valid GPS coordinates within `DISPATCH_SEARCH_RADIUS_KM`, not previously offered/rejected) are ranked by:
   - **Offer headroom first**: riders with `current_active_orders + pending_offers_count < max_active_orders` are prioritized over saturated riders so hotspot bursts do not starve orders.
   - **Nearest Haversine distance** to the restaurant.
   - **Lowest combined load** (`current_active_orders + pending_offers_count`), then deterministic ID tie-break.
4. A single active pending offer is created per order (`uq_pending_offer_per_order`) with a TTL (`DISPATCH_OFFER_TTL_SECONDS`, default `30s`) and distance-based payout (`$4.00 + $1.25/km`).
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
- **Idempotency Request Hashing**: Replaying `POST /api/orders` with the same `Idempotency-Key` returns the original order (`200` with `Idempotent-Replay: true`).

## Environment Setup

Copy `.env.example` to `.env` and fill in values (never commit `.env`):

```bash
cp .env.example .env
```

Required production variables:
- `NODE_ENV=production`, `PORT=3000`, `APP_URL`, `CORS_ALLOWED_ORIGINS`
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD` (and `SQL_ADMIN_USER`/`SQL_ADMIN_PASSWORD` for Drizzle Kit)
- `FIREBASE_PROJECT_ID`, `INITIAL_ADMIN_EMAIL`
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
npm run webhook:sign -- --order-id <ORDER_UUID> --amount-cents 2008
```

### Drizzle Migrations

- Drizzle Kit config: `src/db/drizzle.config.ts`
- Migrations in `drizzle/`:
  - `0000_order_management.sql` – `0004_concurrency_constraints.sql` (tracked with snapshots in `drizzle/meta/`)
  - `0005_payment_webhook_order_status.sql` (applied on live Cloud SQL PostgreSQL; adds `payment_status`, `paid_at`, `idx_orders_payment_status`, and payment check constraints)
- Schema verification confirmed all 15 tables in `public`, `chk_order_payment_paid_requires_timestamp`, and all 12 `uq_*` unique indexes are present on Cloud SQL PostgreSQL.

## API Reference (Required Challenge Endpoints)

Full machine-readable OpenAPI 3.0.3 spec is served at **`GET /api/openapi.json`**.

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `POST /api/orders` | Firebase Bearer | Create order with server-computed pricing and optional `Idempotency-Key` |
| `GET /api/orders/:id` | Firebase Bearer (owner/restaurant/rider/admin) | Fetch order receipt, payment, timeline, rider, and latest location |
| `POST /api/orders/:id/status` | Firebase Bearer (role-gated) | Transition status along valid lifecycle states |
| `GET /api/orders/:id/track` | Firebase Bearer (owner/restaurant/rider/admin) | Express SSE live tracking stream (`?format=json` for snapshot) |
| `POST /api/riders/:id/location` | Firebase Bearer (owner rider or admin) | Record real GPS coordinates for a rider |
| `GET /api/riders/:id/offers` | Firebase Bearer (owner rider or admin) | List pending dispatch offers |
| `POST /api/riders/:id/offers/:offerId/accept` | Firebase Bearer (owner rider or admin) | Atomically accept a pending offer with capacity checks |
| `POST /api/payments/webhook` | HMAC-SHA256 (`X-Webhook-Signature`) | Verify raw request body and process payment events idempotently |
| `POST /api/ai/track/ask` | Firebase Bearer (customer owner or admin) | Grounded AI tracking assistant with factual PostgreSQL fallback |
| `POST /api/eval/actors` | `ADMIN` Bearer or `X-Eval-Secret` | Lookup seeded eval actors or seed an isolated fixture |

### Example Requests & Responses

**`POST /api/orders`** (header `Idempotency-Key: ord-12345`)
```json
// Request
{
  "restaurantId": "763e7afc-7bc5-4f8c-9f23-b85edec852c2",
  "items": [{ "foodItemId": "<FOOD_UUID>", "quantity": 2 }],
  "deliveryAddress": "500 Barton Springs Rd",
  "deliveryCity": "Austin",
  "deliveryPostalCode": "78704",
  "paymentMethod": "stripe"
}
// Response (201 Created)
{
  "order": {
    "id": "<ORDER_UUID>",
    "orderNumber": "TL-65908783",
    "status": "PLACED",
    "paymentStatus": "pending",
    "totalAmount": "20.08"
  },
  "replayed": false
}
```

**`POST /api/orders/:id/status`**
```json
// Request
{ "status": "READY", "note": "Packed and ready for pickup." }
// Response (200 OK)
{ "order": { "id": "<ORDER_UUID>", "status": "READY" } }
```

**`POST /api/riders/:id/location`**
```json
// Request
{ "latitude": 30.258, "longitude": -97.746, "speedKmh": 18.5 }
// Response (200 OK)
{ "location": { "latitude": "30.258000", "longitude": "-97.746000" } }
```

**`POST /api/riders/:id/offers/:offerId/accept`**
```json
// Response (200 OK)
{ "assignment": { "order_id": "<ORDER_UUID>", "rider_id": "<RIDER_UUID>", "status": "accepted" } }
```

**`POST /api/payments/webhook`** (headers: `X-Webhook-Signature: t=...,v1=...`, raw JSON body)
```json
{
  "event_id": "evt_mock_12345",
  "event_type": "payment.succeeded",
  "provider": "stripe",
  "occurred_at": "2026-12-22T09:35:00.000Z",
  "data": {
    "order_id": "<ORDER_UUID>",
    "provider_payment_id": "mock_pi_12345",
    "amount_cents": 2008,
    "currency": "USD"
  }
}
```

**`POST /api/ai/track/ask`**
```json
// Request
{ "orderId": "<ORDER_UUID>", "question": "Where is my order?" }
// Response (200 OK)
{ "answer": "Order TL-65908783 is ready for pickup and assigned to Maya Lin.", "source": "fallback" }
```

**`POST /api/eval/actors`** (header `X-Eval-Secret: <EVAL_API_SECRET>` or `ADMIN` Bearer token)
```json
// Request
{ "mode": "lookup" }
// Response (200 OK)
{ "actors": { "mode": "lookup", "restaurant": { "slug": "greenhouse-kitchen" }, "riders": [{ "fullName": "Maya Lin" }] } }
```

## Automated Testing

Run all suites with Node's built-in test runner via `tsx`:

```bash
npx tsx --test tests/auth.test.ts tests/restaurant.test.ts tests/order.test.ts tests/rider.test.ts
npx tsx --test tests/dispatch.test.ts tests/tracking.test.ts tests/tracking-ai.test.ts tests/payment-webhook.test.ts
npx tsx --test tests/concurrency.integration.test.ts
npx tsx --test tests/qa-frontend-and-api.test.ts
```

Latest verified backend execution results:
- `auth`, `restaurant`, `order`, `rider`: **70 / 70 passed**
- `dispatch`, `tracking`, `tracking-ai`, `payment-webhook`: **27 / 27 passed**
- `concurrency.integration` (Scenarios A–D): **4 / 4 passed**
- Total backend suites: **101 / 101 passed**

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

Measured HTTP catalog response times (cold vs warm bounded TTL cache against remote Cloud SQL PostgreSQL):
- `GET /api/restaurants`: 175.0 ms cold → **3.42 ms** avg warm (max 5.07 ms)
- `GET /api/restaurants/greenhouse-kitchen`: 1,031.09 ms cold → **2.25 ms** avg warm (max 3.81 ms)
- `GET /api/riders`: 207.97 ms cold → **2.10 ms** avg warm (max 5.41 ms)

## Deployment Notes

- **Frontend + Backend (Unified Express Server)**: `npm run build` outputs the React SPA to `dist/`, and `NODE_ENV=production npm start` serves both `/api/*` and the built SPA with fallback routing on `0.0.0.0:$PORT`.
- **Standalone Worker**: Optionally run `npm run worker:dispatch` as a separate process with `DISABLE_EMBEDDED_DISPATCH_WORKER=true` on the web service.
- **CORS**: Set `APP_URL` and `CORS_ALLOWED_ORIGINS` (comma-separated origins) in production. No wildcard `*` is ever emitted on authenticated routes.
- **Security**: `firebase-applet-config.json` contains only the scoped public Firebase Web SDK configuration (standard client config); all private credentials remain in server-side environment variables.

## Final Submission Checklist

- [x] Frontend stack intact (React 19, TypeScript, Vite, Tailwind CSS v4, Leaflet, Axios, Firebase Auth)
- [x] Backend stack intact (Node.js 22, Express 4, TypeScript, Zod v4, SSE)
- [x] Hosted Cloud SQL PostgreSQL verified (15 tables, check constraints, 12 unique indexes)
- [x] All 10 required challenge endpoints implemented and documented in `/api/openapi.json`
- [x] Strict CORS allowlist, security headers, `X-Request-Id`, and structured JSON request logging configured
- [x] Production `.env.example` contains zero secrets
- [x] `README.md` complete (architecture, dispatch algorithm, concurrency, setup, API examples, tests, load test)
- [x] Automated backend tests executed and passing (`101 / 101`)
- [ ] **Action required by owner**: Confirm your GitHub repository visibility is **Public** after pushing via the GitHub button
- [ ] **Action required by owner**: Set `PAYMENT_WEBHOOK_SECRET`, `CORS_ALLOWED_ORIGINS`, `EVAL_API_SECRET` (if using eval endpoints), and `GEMINI_API_KEY` in production secrets, click **Publish**, and smoke-test the live deployed URL
