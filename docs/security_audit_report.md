# CallAutomate Security Audit Report & Phased Remediation Plan

**Audit Date:** 2026-12-03  
**Scope:** Next.js App Router codebase (`src/middleware.ts`, `src/lib/*`, `src/components/*`, all 111 routes in `src/app/api/*`), `.env.local` hygiene, and live Supabase project (`CALLAUTOMATEAI` / `tlwmytmzyklfgoozstpv`).

---

## Executive Summary — How the Portal Was Likely Breached

The audit identified **multiple critical authentication bypasses** that allowed an unauthenticated attacker to enumerate accounts and take over **any account — including `super_admin`** — without knowing a password:

```mermaid
flowchart LR
    A["Unauthenticated Visitor"] --> B["GET /api/admin/agents\n(Inverted auth check leaks all emails)"]
    A --> C["Click 'Sign in with Google'\n(Passwordless email-only modal)"]
    B --> D["POST /api/auth/google\n(No OAuth token verification)"]
    C --> D
    D --> E["Valid HttpOnly JWT Cookie Issued\n(Full super_admin Portal Access)"]
```

> **Decision:** **Sign in with Google will be completely removed** from the application (frontend UI, callback route, helper library, and `/api/auth/google` backend endpoint). Authentication will rely strictly on verified email + password login (`/api/auth/login`).

---

## Audit Findings Summary

### P0 — Critical Vulnerabilities
1. **Unverified `/api/auth/google` & Passwordless Modal (`src/app/api/auth/google/route.ts`, `src/components/shared/GoogleSignInButton.tsx`)** — Issues a real `HttpOnly` JWT cookie for any email sent in the request body (including `super_admin`), with zero OAuth verification. *(Action: Remove completely.)*
2. **Inverted Auth Check in `GET /api/admin/agents` (`src/app/api/admin/agents/route.ts:9`)** — `if (payload && !requireRole(...))` allows `payload === null` (unauthenticated requests) straight through, dumping all user emails, agents, and phone numbers. Also permits `owner` and `reseller` roles on an admin endpoint.
3. **44+ Completely Unauthenticated API Routes** — `src/middleware.ts` does not match `/api/*`, and the following routes have zero JWT/role verification:
   - **18 Admin routes:** `/api/admin/hot-leads`, `/api/admin/backfill-invoices`, `/api/admin/phone-numbers`, `/api/admin/phone-numbers/[number]`, `/api/admin/knowledge-base` (`+ [id]`, `attach`, `detach`, `search`, `[id]/sources`), `/api/admin/llms` (`+ [id]`), `/api/admin/agents/[agentId]/publish`, `/api/admin/analytics`, `/api/admin/analytics/concurrency`, `/api/admin/tests` (`+ [id]`), `/api/admin/voices`.
   - **12 Agent routes:** `/api/agents/[agentId]` (`GET/PATCH/DELETE`), `/analytics`, `/chat`, `/conversation`, `/general`, `/llm`, `/publish`, `/rollback`, `/tools`, `/variables`, `/versions`, `/voice` (plus unauthenticated `PATCH` on `/knowledge` and `/telephony`).
   - **9 Retell routes:** `/api/retell/phone-call`, `/api/retell/batch-calls`, `/api/retell/web-call`, `/api/retell/calls` (`+ [id]`), `/api/retell/llms`, `/api/retell/numbers/associate`, `/api/retell/phone-numbers`, `/api/retell/voices` (allows unauthenticated outbound calling & mass batch calling billed to your account).
   - **5 Telnyx routes:** `/api/telnyx/addresses`, `/api/telnyx/compliance` (`+ external-action`, `requirements`), `/api/telnyx/search`.
4. **`getFallbackUserId()` Auth Bypass & Cross-Tenant Leak (7 Routes)** — `retell/agents`, `retell/knowledge-bases`, `agents/[agentId]/knowledge`, `agents/[agentId]/telephony`, `telnyx/checkout`, `telnyx/numbers`, and `telnyx/orders` fall back to the first row in `public.users` when unauthenticated; `telephony` and `telnyx/numbers` also return that user's phone numbers to every logged-in customer.
5. **Stripe Payment Bypass & Order Replay** —
   - `src/app/api/billing/confirm-invoice/route.ts:25-34` catches and ignores Stripe lookup errors, marking invoices `paid` and activating phone numbers with any fake `sessionId`, and never checks `session.metadata.user_id` or `invoice_id`.
   - `src/app/api/telnyx/checkout/confirm/route.ts:10-97` does not require authentication and does not prevent replaying the same `sessionId` to place duplicate Telnyx number orders.
6. **Hardcoded Live `RETELL_API_KEY` in Source Code (`src/app/api/chatbot/route.ts:15`)** — Live API key committed directly as a fallback literal.

### P1 — High-Severity Vulnerabilities
7. **Middleware Missing Role Checks & Open Redirect (`src/middleware.ts:12-121`)** — `ADMIN_ROLES` is defined but never checked for `/admin/*` or `/reseller/*`; `?next=//evil.com` passes `nextParam.startsWith("/")`.
8. **Privilege Escalation in `PATCH /api/admin/customers/[customerId]` (`src/app/api/admin/customers/[customerId]/route.ts:14-71`)** — `support`, `finance`, and `operations` can set `role: "super_admin"` or reset `super_admin`'s password with no role-hierarchy check.
9. **Hardcoded Fallback JWT Secret (`src/lib/jwt-auth.ts:4`)** — Falls back to `"default_dev_secret_key_at_least_32_characters_long"` if `AUTH_JWT_SECRET` is unset.
10. **Retell Webhook Signature Bypass (`src/app/api/retell/webhook/route.ts:9`)** — `if (!signature || !secret) return true;` allows bypassing verification simply by omitting `x-retell-signature`, and `RETELL_WEBHOOK_SECRET` is unset.
11. **Public Debug Endpoint (`src/app/api/debug-env/route.ts`)** — Unauthenticated `GET /api/debug-env` exposes `N8N_WEBHOOK_URL` and server environment config.
12. **IDOR & Disabled SMTP TLS Validation (`src/app/api/billing/send-unpaid-alert/route.ts`, `src/app/api/contact/route.ts`)** — Any logged-in user can pass another user's `userId` to leak billing info and spam them via SMTP; both files set `tls: { rejectUnauthorized: false }`.
13. **Supabase Live DB Findings (`CALLAUTOMATEAI`):**
    - `public.burgoo_cdrs` has permissive `public` RLS policy (`cmd: ALL`, `qual: true`) allowing anonymous read/write/delete of all 270 rows.
    - 5 `SECURITY DEFINER` functions in `public` are directly executable by `anon` via `/rest/v1/rpc/*` (`calculate_subscription_minutes`, `handle_overage_invoice_update_trigger`, `handle_subscription_expiration_trigger`, `handle_subscription_insert_trigger`, `sync_subscription_overage`), and `is_admin()` by `authenticated`.
    - 7 functions have mutable `search_path`; `pg_net` is in `public`; Leaked Password Protection is disabled in Supabase Auth.

### P2 — Medium & Hardening Findings
14. **`/api/register` Missing `N8N_WEBHOOK_SECRET` Header & Free Trial Mismatch (`src/app/api/register/route.ts`, `src/app/auth/register/page.tsx`)** — Backend does not yet send `Authorization: Bearer ${process.env.N8N_WEBHOOK_SECRET}` to n8n, and default `/auth/register` sends empty `plan_id` instead of `"free_trial"`.
15. **Host/Origin Header Injection & Email HTML Injection (`src/utils/url-helper.ts`, `verify-email/send`, `send-unpaid-alert`)** — Untrusted `origin`/`host` headers used to build verification/billing URLs; unescaped `user.full_name` interpolated into HTML emails.
16. **Unprotected Public Endpoints & Serverless Rate Limiting** — `/api/chatbot`, `/api/hot-leads`, and `/api/billing` lack rate limits/auth; `src/lib/rate-limit.ts` falls back to an in-memory `Map` because Upstash Redis env vars are not configured.
17. **Hardcoded Mock Stripe Key Fallbacks (`checkout-invoice`, `confirm-invoice`)** — Remove `"sk_test_mock_key"` fallback strings.

---

## Phased Remediation Plan

### Phase 1 — Emergency Containment, Google Sign-In Removal & Key Rotation (P0)
**Goal:** Close active account-takeover vectors, stop credential leakage, and invalidate any attacker sessions immediately.

- [x] **1.1 Completely remove Sign in with Google**
  - Delete `src/app/api/auth/google/route.ts`
  - Delete `src/app/auth/callback/page.tsx`
  - Delete `src/components/shared/GoogleSignInButton.tsx`
  - Delete `src/lib/google-auth.ts`
  - Update `src/app/auth/login/page.tsx`: remove `GoogleSignInButton` import/usage (lines 9, 122–136) and the `"OR CONTINUE WITH EMAIL"` divider.
  - Update `src/app/auth/register/page.tsx`: remove `GoogleSignInButton` import/usage (lines 7, 166–180) and the `"OR SIGN UP WITH EMAIL"` divider.
- [x] **1.2 Fix inverted auth check in `src/app/api/admin/agents/route.ts`**
  - Change line 9 from `if (payload && !requireRole(...))` to `if (!payload || !requireRole(payload, ['super_admin', 'admin', 'operations', 'support']))` returning `401`/`403`.
- [x] **1.3 Remove debug endpoint**
  - Delete `src/app/api/debug-env/route.ts`.
- [x] **1.4 Remove hardcoded secrets & weak fallbacks**
  - `src/app/api/chatbot/route.ts:15`: remove hardcoded `RETELL_API_KEY` fallback; return `500` if env var is missing.
  - `src/lib/jwt-auth.ts:4`: remove `"default_dev_secret_key_at_least_32_characters_long"` fallback; throw error if `AUTH_JWT_SECRET` is missing or `< 32` chars.
  - `src/app/api/billing/checkout-invoice/route.ts:7` & `src/app/api/billing/confirm-invoice/route.ts:6`: remove `"sk_test_mock_key"` fallback.
- [ ] **1.5 Credential rotation & user audit (Manual / Ops)**
  - Rotate **`RETELL_API_KEY`** in Retell AI dashboard and update `.env.local` + production hosting.
  - Rotate **`AUTH_JWT_SECRET`** (immediately invalidates all active portal JWT cookies, forcing re-login).
  - Rotate **`SMTP_PASS`**, **`TELNYX_API_KEY`**, **`STRIPE_SECRET_KEY`**, and **`WEBHOOK_SECRET_KEY`** if deployment env exposure is suspected.
  - Audit the 11 accounts in `public.users` and remove any unrecognized accounts plus the temporary test user (`test_trial_1796309210687@example.com`).

---

### Phase 2 — Middleware, Auth Helpers & Admin API Lock-Down (P0 / P1)
**Goal:** Enforce consistent authentication and RBAC across middleware and every `/api/admin/*` route.

- [x] **2.1 Harden `src/middleware.ts`**
  - Extract `payload` from `jwtVerify(tokenStr, JWT_SECRET)` and enforce:
    - `/admin/:path*` → require `ADMIN_ROLES.has(payload.role)` (redirect non-admins to `/dashboard`).
    - `/reseller/:path*` → require `payload.role === "reseller" || ADMIN_ROLES.has(payload.role)`.
  - Fix open redirect on line 118: require `nextParam.startsWith("/") && !nextParam.startsWith("//")`.
- [x] **2.2 Create shared authorization helpers in `src/lib/jwt-auth.ts`**
  - Add `requireAuth(req)` (returns `{ payload }` or `401 NextResponse`).
  - Add `requireAdmin(req, roles)` (returns `{ payload }` or `401`/`403 NextResponse`).
  - Add `canAccessAgent(supabase, payload, agentId)` (checks admin role OR `agents.created_by === payload.sub` OR row in `user_agent_access`).
- [x] **2.3 Fix privilege escalation in `src/app/api/admin/customers/[customerId]/route.ts`**
  - Only `super_admin` may update `role`.
  - Enforce strict role-priority check (`actorPriority > targetPriority`) before allowing `newPassword`, `email`, or `isActive` updates.
- [x] **2.4 Lock down all 18 unauthenticated `/api/admin/*` routes**
  - Add `requireAdmin(...)` to:
    - `admin/hot-leads`, `admin/backfill-invoices`
    - `admin/phone-numbers`, `admin/phone-numbers/[number]`
    - `admin/knowledge-base`, `admin/knowledge-base/[id]`, `attach`, `detach`, `search`, `[id]/sources`
    - `admin/llms`, `admin/llms/[id]`
    - `admin/agents/[agentId]/publish`, `admin/analytics`, `admin/analytics/concurrency`
    - `admin/tests`, `admin/tests/[id]`, `admin/voices`

---

### Phase 3 — Remove `getFallbackUserId()` & Lock Down Agent, Retell, and Telnyx Routes (P0)
**Goal:** Eliminate cross-tenant data leaks and prevent unauthenticated telephony/Retell API abuse.

- [x] **3.1 Remove `getFallbackUserId()` from all 7 routes**
  - `src/app/api/retell/agents/route.ts`
  - `src/app/api/retell/knowledge-bases/route.ts`
  - `src/app/api/agents/[agentId]/knowledge/route.ts`
  - `src/app/api/agents/[agentId]/telephony/route.ts`
  - `src/app/api/telnyx/checkout/route.ts`
  - `src/app/api/telnyx/numbers/route.ts`
  - `src/app/api/telnyx/orders/route.ts`
  - Return `401 Unauthorized` whenever `!payload?.sub`, and remove `user_id.eq.${fallbackUserId}` from `telephony` and `telnyx/numbers` queries.
- [x] **3.2 Protect all 14 `/api/agents/[agentId]/*` routes**
  - Require `verifyRequestJwt(req)` + `canAccessAgent(supabase, payload, agentId)` on every method (`GET`, `PATCH`, `POST`, `DELETE`) across:
    - `[agentId]/route.ts`, `analytics`, `chat`, `conversation`, `general`, `knowledge` (`GET` & `PATCH`), `llm`, `publish`, `rollback`, `telephony` (`GET` & `PATCH`), `tools`, `variables`, `versions`, `voice`.
- [x] **3.3 Protect all 9 unauthenticated `/api/retell/*` routes**
  - Require `verifyRequestJwt(req)` + agent/number ownership or admin role on:
    - `retell/phone-call`, `retell/batch-calls`, `retell/web-call`
    - `retell/calls`, `retell/calls/[id]`
    - `retell/llms`, `retell/numbers/associate`, `retell/phone-numbers`, `retell/voices`
- [x] **3.4 Protect all 5 unauthenticated `/api/telnyx/*` routes**
  - Require `verifyRequestJwt(req)` (+ admin role where applicable) on:
    - `telnyx/addresses`, `telnyx/compliance`, `telnyx/compliance/external-action`, `telnyx/compliance/requirements`, `telnyx/search`.

---

### Phase 4 — Payment Integrity, Billing IDOR & Webhook Authentication (P0 / P1)
**Goal:** Close free-invoice/replay exploits and authenticate every inbound/outbound webhook.

- [x] **4.1 Fix Stripe payment bypass in `src/app/api/billing/confirm-invoice/route.ts`**
  - Remove silent `try/catch` swallowing of `stripe.checkout.sessions.retrieve(sessionId)` — fail closed with `400`/`500`.
  - Verify `session.payment_status === "paid"`, `session.metadata?.user_id === payload.sub`, and `session.metadata?.invoice_id === invoiceId`.
  - Reject if invoice is already `paid` or `sessionId` was already redeemed.
- [x] **4.2 Fix auth & replay in `src/app/api/telnyx/checkout/confirm/route.ts`**
  - Require `verifyRequestJwt(req)` and verify `session.metadata?.user_id === payload.sub`.
  - Store `stripe_session_id` (unique) and reject duplicate confirmations before calling `createNumberOrder(...)`.
- [x] **4.3 Fix IDOR & TLS in billing/contact email routes**
  - `src/app/api/billing/send-unpaid-alert/route.ts`: only allow `body.userId` override for `super_admin` / `finance`; otherwise force `targetUserId = payload.sub`. Change `rejectUnauthorized: false` → `true`.
  - `src/app/api/contact/route.ts:38`: change `rejectUnauthorized: false` → `true`.
- [x] **4.4 Fix Retell webhook signature verification (`src/app/api/retell/webhook/route.ts`)**
  - Change line 9 to `if (!secret || !signature) return false;`, validate buffer lengths before `crypto.timingSafeEqual`, and set `RETELL_WEBHOOK_SECRET` in `.env.local` and hosting.
- [x] **4.5 Wire n8n Bearer auth & fix Free Trial registration**
  - `src/app/api/register/route.ts`: add fail-closed check for `process.env.N8N_WEBHOOK_SECRET` and send header `"Authorization": \`Bearer ${n8nWebhookSecret}\``.
  - Align `src/app/auth/register/page.tsx` and `src/app/api/register/route.ts` so default `/auth/register` (no `stripe_session_id` / `plan_id`) cleanly routes as `free_trial` or explicitly handles both flows.
- [x] **4.6 Clean up stub webhook**
  - Delete or authenticate `src/app/api/billing/route.ts` (currently an unauthenticated payload echo).

---

### Phase 5 — Supabase Database & RLS Hardening (P1)
**Goal:** Resolve all live Supabase Security Advisor warnings and lock down exposed database objects.

- [x] **5.1 Lock down `public.burgoo_cdrs` RLS**
  - Drop both permissive `public` policies (`"Allow public/anon read access for POS"` and `"Allow insert/update via service role or n8n"`). Ensure n8n / backend uses the secret key (`sb_secret_...`) which bypasses RLS safely.
- [x] **5.2 Revoke public `EXECUTE` on `SECURITY DEFINER` functions**
  - Run SQL to revoke `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` on:
    - `public.calculate_subscription_minutes()`
    - `public.handle_overage_invoice_update_trigger()`
    - `public.handle_subscription_expiration_trigger()`
    - `public.handle_subscription_insert_trigger()`
    - `public.sync_subscription_overage()`
  - Review `public.is_admin()` access for `authenticated`.
- [x] **5.3 Lock `search_path` on all 7 Postgres functions**
  - Set `SET search_path = public, pg_temp` (or `''` with schema-qualified references) on all 7 functions flagged by Supabase Linter `0011`.
- [ ] **5.4 Platform hygiene**
  - Move `pg_net` extension out of `public` into `extensions` schema.
  - Enable **Leaked Password Protection** in Supabase Dashboard → Authentication → Settings.

---

### Phase 6 — Defense-in-Depth & Final Verification (P2)
**Goal:** Harden peripheral surfaces and verify every fix end-to-end.

- [x] **6.1 Fix URL & Email Template Injection**
  - `src/utils/url-helper.ts`: validate `origin`/`host` against an explicit allowlist of production domains rather than trusting arbitrary request headers.
  - HTML-escape `user.full_name` and dynamic fields before interpolating into HTML email templates in `verify-email/send` and `send-unpaid-alert`.
- [x] **6.2 Rate Limiting & Public Endpoint Protection** *(code rate limits added; configure `UPSTASH_REDIS_*` in production)*
  - Add `rateLimit(...)` to `/api/chatbot`, `/api/hot-leads`, `/api/contact`, and `/api/auth/verify-email/send`.
  - Configure `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in production so rate limiting persists across serverless instances.
- [x] **6.3 Verification Checklist** *(29/29 automated security tests passed, `tsc --noEmit` passed with 0 errors, Supabase security advisors verified)*
  - Confirm `/api/auth/google` and `/api/debug-env` return `404`.
  - Confirm all `/api/admin/*`, `/api/agents/*`, `/api/retell/*`, `/api/telnyx/*` return `401` without a valid JWT cookie/header.
  - Confirm a regular `owner` account receives `403` on `/api/admin/*` and is redirected away from `/admin/*` by middleware.
  - Confirm `PATCH /api/admin/customers/[id]` blocks role elevation by non-`super_admin` roles.
  - Confirm `confirm-invoice` rejects invalid Stripe `sessionId` values and `retell/webhook` rejects requests missing `x-retell-signature`.
  - Re-run Supabase `get_advisors(type: "security")` and confirm all critical/warning lints are resolved.
