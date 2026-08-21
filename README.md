# Voltra

> A full-stack e-commerce storefront built with Next.js 15, featuring atomic stock reservation, idempotent Stripe webhook processing, and a dual-database architecture (Sanity CMS + PostgreSQL).

![Next.js](https://img.shields.io/badge/Next.js-15.2.1-black?logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-4169E1?logo=postgresql)
![Prisma](https://img.shields.io/badge/Prisma-7.9-2D3748?logo=prisma)
![Stripe](https://img.shields.io/badge/Stripe-Payments-635BFF?logo=stripe)
![Clerk](https://img.shields.io/badge/Clerk-Auth-6C47FF?logo=clerk)

---

## Project Overview

Voltra is a production-oriented electronics e-commerce application. It solves the classic e-commerce problem of **inventory correctness under concurrent load** — ensuring that two users checking out simultaneously for the last unit of a product cannot both succeed.

The application uses **Sanity** as a headless CMS for product content (images, descriptions, categories, brands, blog posts) and **PostgreSQL via Supabase** as the transactional database for orders and real-time stock levels. These two systems have clearly separated responsibilities, and PostgreSQL is the authoritative source of truth for stock.

---

## Key Features

### Storefront
- Home page with featured banner, product grid, category showcase, brand section, and blog preview
- Shop page with real-time client-side filtering by category, brand, and price range
- Product detail pages fetched by slug from Sanity
- Deals section for discounted products

### Cart & Checkout
- Cart state managed with Zustand, persisted to `localStorage` via `zustand/middleware`
- Discount calculation displayed at checkout alongside subtotal
- Stripe Checkout with 30-minute session expiry, promotion code support, and automatic invoice generation
- Existing Stripe customers are matched by email and reused; new customers are created inline

### Stock Management
- Stock is tracked in PostgreSQL, not Sanity — Sanity's stock field is display-only after initial seeding
- Atomic `UPDATE ... WHERE stock >= qty` prevents overselling under concurrent checkout without application-level locks
- Full rollback: if any item in a multi-item cart fails stock reservation, all previously reserved items are released before the error propagates

### Order Lifecycle
- Orders are created as `PENDING` in PostgreSQL before the Stripe session is opened
- Stripe webhook (`checkout.session.completed`) marks orders `PAID` and records invoice details
- Stripe webhook (`checkout.session.expired`) releases reserved stock and marks orders `CANCELLED`
- Webhook handler uses an idempotency guard (`processed_stripe_events` table, `ON CONFLICT DO NOTHING`) so duplicate webhook deliveries are safely skipped

### Wishlist
- Client-side wishlist persisted via Zustand; supports add, remove, reset, and direct "Add to Cart" from the wishlist page

### User Orders
- Authenticated users see only their `PAID` orders, fetched from PostgreSQL and sorted by creation date

### Blog
- Blog posts, categories, and authors managed entirely in Sanity CMS
- Individual post pages, category filtering, and "other posts" sidebar

### Embedded Sanity Studio
- Full Sanity Studio is accessible at `/studio` within the same Next.js application

---

## Why This Project Is Technically Interesting

### Atomic Stock Reservation Without Application-Level Locks

```sql
UPDATE product_stock
SET stock = stock - $qty, updated_at = NOW()
WHERE sanity_id = $sanityId AND stock >= $qty
```

This single statement atomically checks and decrements stock. PostgreSQL's row-level lock during `UPDATE` ensures that two concurrent checkouts on the last unit cannot both succeed — one `UPDATE` affects 1 row, the other affects 0 rows and triggers `OutOfStockError`. This is verified by a dedicated concurrency test.

### Idempotent Webhook Processing

Stripe documents that webhooks may be delivered more than once. The webhook handler inserts each event ID into a `processed_stripe_events` table using `INSERT ... ON CONFLICT DO NOTHING`. If the insert returns 0 affected rows, the event has already been processed and the handler returns `200` immediately, preventing duplicate order updates.

### Dual-Database Architecture with Clear Separation of Concerns

| Concern | System |
|---|---|
| Product content, images, descriptions, categories, brands, blog | Sanity CMS (GROQ queries) |
| Stock levels (authoritative), orders, order items, Stripe events | PostgreSQL (Prisma ORM) |

This design means the CMS can be updated freely without risking transactional data integrity.

### Server Actions for Checkout

The checkout flow is implemented as a Next.js 15 Server Action (`"use server"`), keeping Stripe API calls, Prisma writes, and stock reservation entirely server-side — no client-side exposure of sensitive logic.

### Prisma 7 Driver Adapter

The Prisma client uses `@prisma/adapter-pg` (the Prisma 7 driver adapter pattern), which connects directly through the `pg` library and is compatible with Supabase's pgBouncer connection pooler.

---

## Tech Stack

| Layer | Technology | Version | Purpose |
|---|---|---|---|
| Framework | Next.js | 15.2.1 | App Router, Server Actions, API Routes |
| Language | TypeScript | 5.x | Type safety across the full stack |
| CMS | Sanity | 3.x | Headless CMS for all product/blog content |
| ORM | Prisma | 7.9 | PostgreSQL schema, migrations, typed queries |
| Database | PostgreSQL (Supabase) | — | Orders, stock, idempotency table |
| Auth | Clerk | 6.x | Authentication, middleware route protection |
| Payments | Stripe | 18.x | Checkout Sessions, webhooks, invoices |
| State | Zustand | 5.x | Cart and wishlist with localStorage persistence |
| UI | Radix UI + Tailwind CSS | — | Accessible component primitives |
| Animations | Motion (Framer Motion) | 12.x | UI transitions |
| Carousel | Embla Carousel | 8.x | Product image carousel |
| Toasts | React Hot Toast | 2.x | User notifications |

---

## System Architecture

```mermaid
flowchart TD
    Browser["Browser (Client)"]
    Clerk["Clerk Auth"]
    NextJS["Next.js 15 App\n(App Router + Server Actions)"]
    Sanity["Sanity CMS\n(GROQ queries)"]
    Stripe["Stripe\n(Checkout + Webhooks)"]
    Supabase["Supabase PostgreSQL\n(via pgBouncer)"]
    Studio["/studio\n(Embedded Sanity Studio)"]

    Browser -->|"requests + Server Actions"| NextJS
    NextJS -->|"GROQ"| Sanity
    NextJS -->|"Prisma (driver adapter)"| Supabase
    NextJS -->|"Stripe SDK"| Stripe
    NextJS -->|"ClerkProvider"| Clerk
    Stripe -->|"webhook POST /api/webhook"| NextJS
    Browser --> Studio
```

---

## Application Flow

### Checkout & Order Lifecycle

```text
User clicks "Checkout"
        |
Server Action: createCheckoutSession()
        |
1. reserveStock() -- atomic UPDATE in PostgreSQL for each item
   If any item fails --> rollback all previously reserved items --> throw OutOfStockError
        |
2. prisma.order.create() -- order saved as PENDING
        |
3. stripe.checkout.sessions.create() -- 30-min expiry session
        |
4. prisma.order.update() -- link Stripe session ID to order
        |
User redirected to Stripe Checkout
        |
  checkout.session.completed  --> Order marked PAID + invoice stored
  checkout.session.expired    --> Stock released + Order marked CANCELLED
        |
Idempotency: event ID recorded in processed_stripe_events (ON CONFLICT DO NOTHING)
```

### Authentication Flow

```text
All routes pass through Clerk middleware (middleware.ts)
        |
ClerkProvider wraps the client layout
        |
Protected actions (checkout, orders) require authenticated session
        |
Clerk user ID is stored on orders for per-user order retrieval
```

---

## Project Structure

```text
voltra/
├── app/
│   ├── (client)/               # Main storefront routes
│   │   ├── api/webhook/        # Stripe webhook handler
│   │   ├── cart/               # Cart page
│   │   ├── orders/             # User order history
│   │   ├── product/[slug]/     # Product detail pages
│   │   ├── shop/               # Filterable shop page
│   │   ├── wishlist/           # Wishlist page
│   │   ├── deal/               # Deal products page
│   │   ├── brand/[slug]/       # Brand-specific product pages
│   │   ├── blog/               # Blog listing and detail pages
│   │   └── success/            # Post-checkout success page
│   └── studio/                 # Embedded Sanity Studio
├── actions/
│   └── createCheckoutSession.ts  # Server Action: stock reservation + Stripe session
├── components/                   # All React components
├── lib/
│   ├── orders.ts               # Fetch user orders from PostgreSQL
│   ├── prisma.ts               # Prisma client singleton (driver adapter)
│   ├── stock.ts                # Atomic reserveStock / releaseStock
│   └── stripe.ts               # Stripe client singleton
├── prisma/
│   ├── schema.prisma           # Database schema
│   ├── seed.ts                 # Sync Sanity stock into PostgreSQL
│   └── tests/
│       ├── race-condition.ts   # Concurrency test for atomic stock reservation
│       └── check-events.ts     # Verify idempotency guard
├── sanity/
│   ├── queries/                # GROQ queries for all Sanity data
│   ├── schemaTypes/            # Sanity document schemas
│   └── lib/                    # Sanity client, live, image helpers
├── store.ts                    # Zustand store (cart + wishlist)
├── middleware.ts               # Clerk auth middleware
└── next.config.ts              # Next.js configuration
```

---

## Database Design

```mermaid
erDiagram
    Order {
        String id PK
        String orderNumber UK
        String userId
        String stripeCheckoutSessionId UK
        String stripePaymentIntentId
        String customerName
        String customerEmail
        String currency
        Decimal totalPrice
        Decimal amountDiscount
        OrderStatus status
        String invoiceId
        String invoiceUrl
        Json shippingAddress
        DateTime createdAt
    }
    OrderItem {
        String id PK
        String orderId FK
        String sanityId
        Int quantity
        Decimal priceAtPurchase
    }
    ProductStock {
        String id PK
        String sanityId UK
        Int stock
        DateTime updatedAt
    }
    ProcessedStripeEvent {
        String eventId PK
        DateTime processedAt
    }

    Order ||--o{ OrderItem : "contains"
```

**Design notes:**
- `sanityId` on `OrderItem` and `ProductStock` links PostgreSQL records to Sanity CMS documents without a foreign key — Sanity and PostgreSQL remain independently queryable.
- `priceAtPurchase` captures the price at the time of the order, so historical orders are not affected by future price changes.
- `ProcessedStripeEvent` uses the Stripe event ID as its primary key to guarantee O(1) idempotency lookups.
- `OrderStatus` enum: `PENDING` transitions to `PAID` or `CANCELLED`.

---

## API

| Method | Endpoint | Purpose | Auth |
|---|---|---|---|
| `POST` | `/api/webhook` | Receive and process Stripe webhook events | Stripe signature |

All other data operations are handled via Next.js Server Actions and direct Sanity GROQ queries from Server Components.

---

## Authentication & Security

- **Clerk middleware** runs on every request (configured in `middleware.ts`) and applies to all app and API routes.
- **`ClerkProvider`** wraps the entire client layout, making auth state available to all client components.
- **Stripe webhook signature verification** — the webhook handler calls `stripe.webhooks.constructEvent()` with the raw request body and `stripe-signature` header. Requests with invalid or missing signatures are rejected with `400`.
- **Server-side payment logic** — the `createCheckoutSession` Server Action runs entirely on the server. Stripe secret keys, Prisma queries, and stock operations are never exposed to the client.
- **Idempotency guard** — duplicate webhook deliveries cannot cause duplicate order updates.

---

## Testing

The project includes concurrency verification scripts in `prisma/tests/`:

### Race Condition Test (`prisma/tests/race-condition.ts`)

Fires 10 concurrent `reserveStock` calls against a product seeded with 1 unit of stock. Verifies that exactly 1 request succeeds and the remaining 9 receive `OutOfStockError`. Proves that the atomic `UPDATE ... WHERE stock >= qty` pattern is safe under concurrency.

```bash
npx tsx prisma/tests/race-condition.ts <sanity_product_id>
```

### Idempotency Check (`prisma/tests/check-events.ts`)

Queries the `processed_stripe_events` table and confirms that event IDs are being recorded, demonstrating the idempotency guard is active.

```bash
npx tsx prisma/tests/check-events.ts
```

---

## Performance Considerations

- **Sanity Live client** — product and blog data is fetched using Sanity's live content API (`sanityFetch`), enabling real-time content updates without full rebuilds.
- **Prisma client singleton** — `prisma.ts` reuses a single `PrismaClient` instance across hot reloads in development and across requests in production, preventing connection pool exhaustion.
- **Client-side shop filtering** — the Shop page fetches filtered products directly from the Sanity client on filter changes, avoiding full page reloads.
- **pgBouncer connection pooling** — `DATABASE_URL` points to Supabase's pgBouncer endpoint (port 6543), while `DIRECT_URL` points to the direct connection (port 5432) for migrations.
- **Next.js Turbopack** — the dev server uses `--turbopack` for faster HMR.

---

## Local Development Setup

### Prerequisites

- Node.js 20+
- A [Supabase](https://supabase.com) project with PostgreSQL
- A [Sanity](https://sanity.io) project with content populated
- A [Clerk](https://clerk.com) application
- A [Stripe](https://stripe.com) account (test mode)

### Installation

```bash
git clone <repository-url>
cd voltra
npm install
```

### Environment Variables

Create a `.env.local` file at the root. Do not commit real secrets.

| Variable | Purpose | Required |
|---|---|---|
| `NEXT_PUBLIC_SANITY_PROJECT_ID` | Sanity project ID | Yes |
| `NEXT_PUBLIC_SANITY_DATASET` | Sanity dataset (e.g. `production`) | Yes |
| `NEXT_PUBLIC_SANITY_API_VERSION` | Sanity API version (e.g. `2025-03-20`) | Yes |
| `SANITY_API_READ_TOKEN` | Sanity read token for server-side fetches | Yes |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key | Yes |
| `CLERK_SECRET_KEY` | Clerk secret key | Yes |
| `STRIPE_SECRET_KEY` | Stripe secret key | Yes |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe publishable key | Yes |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret | Yes |
| `NEXT_PUBLIC_BASE_URL` | App base URL (e.g. `http://localhost:3000`) | Yes |
| `DATABASE_URL` | Supabase pgBouncer connection string | Yes |
| `DIRECT_URL` | Supabase direct connection string (for migrations) | Yes |

### Database Setup

```bash
# Push Prisma schema to your PostgreSQL database
npx prisma db push

# Sync initial stock levels from Sanity into PostgreSQL
npx tsx prisma/seed.ts
```

### Running the Application

```bash
npm run dev
```

App will be available at `http://localhost:3000`.
Sanity Studio is accessible at `http://localhost:3000/studio`.

For local Stripe webhook testing, use the [Stripe CLI](https://stripe.com/docs/stripe-cli):

```bash
stripe listen --forward-to localhost:3000/api/webhook
```

---

## Screenshots

> Add screenshots or a demo GIF here.

---

## Future Improvements

- **Admin dashboard** — order management and stock editing UI within the app
- **Automated CI/CD** — GitHub Actions pipeline for lint, type-check, and deployment
- **Search** — full-text product search using Sanity's search API or Algolia
- **Email notifications** — transactional emails on order confirmation and shipment
- **Rate limiting** — protect the webhook endpoint and Server Actions against abuse
- **End-to-end tests** — Playwright or Cypress coverage for the checkout flow

---

## Resume Summary

Built **Voltra**, a full-stack e-commerce platform using **Next.js 15**, **Sanity CMS**, **PostgreSQL (Supabase)**, **Prisma 7**, **Clerk**, and **Stripe**. Implemented atomic stock reservation using PostgreSQL row-level locking to prevent overselling under concurrent checkout, idempotent Stripe webhook processing with a deduplication table, and a dual-database architecture separating content management from transactional data.

---

## Skills Demonstrated

### Backend & API
- Next.js 15 Server Actions and App Router API routes
- Stripe Checkout Session creation, webhook signature verification, and event handling
- Idempotent webhook processing with database-level deduplication

### Database
- PostgreSQL schema design with Prisma 7 (driver adapter pattern)
- Atomic SQL for concurrent stock reservation
- Dual-database architecture (CMS + transactional DB with clear boundary)
- Connection pooling with pgBouncer via Supabase

### Frontend
- React 19 with Next.js App Router (Server + Client Components)
- Zustand for client-side cart and wishlist state with localStorage persistence
- Dynamic client-side filtering with Sanity GROQ queries
- Radix UI accessible component primitives

### Engineering
- Concurrency testing for race condition verification
- Graceful rollback of partial operations (multi-item stock reservation)
- Separation of concerns between content system and transactional system
- TypeScript throughout (Sanity typegen for CMS types, Prisma client for DB types)
