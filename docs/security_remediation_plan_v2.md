# Security Remediation Plan v2 (Dec 4, 2026 Vulnerability Report)

**Target Codebase:** `CallAutomate Portal` (base commit `cdb0f75`)  
**Supabase Project:** `CALLAUTOMATEAI` (`tlwmytmzyklfgoozstpv`)

---

## Live Verification Notes (Before Execution)

Before designing this plan, all 18 findings (`C-1`–`L-4`) were verified against both the **current source tree** and the **live Supabase database**:

- **C-2 (Live DB vs Migrations):** In the live Supabase DB, all 24 deployed `public` tables already have `rls_enabled = true` with `policies = []` (no `anon` access), and the 8 `retell_*` expansion tables are not deployed. **However**, the migration files in `supabase/migrations/` still contain open `USING (true)` policies and missing `ENABLE ROW LEVEL SECURITY` statements, which would expose any fresh/staging deployment. Both the migration files and an idempotent DB migration will be fixed.
- **C-1 (Extended):** Beyond the 5 listed Retell routes, `GET /api/retell/llms` also exposes all tenant LLM prompts across the shared Retell account and is included in Phase 1.
- **H-2:** `public.plans` already has a `stripe_price_id` column (`free_trial`, `beginner`, `pro`, `enterprise`), enabling clean server-side price lookup without schema changes to `plans`.
- **H-4:** All **19** `.or(...)` calls were located across 14 files.
- **M-5:** Exactly **4** browser files import `@/lib/supabase`: `use-dashboard-query.ts`, `use-recordings-query.ts`, `adminUsersService.ts`, and `call-logs-service.ts`.

---

## Phase 1 — Critical Multi-Tenant Isolation, Filter Injection & Migration RLS (`C-1`, `C-2`, `H-4`)

- [x] **1.1 Eliminate PostgREST Filter Injection (`H-4`)**
  - Create `src/lib/validators.ts` (`isValidUuid`, `isValidAgentId`, `isValidPhoneNumber`) and `findAgentByIdentifier(...)`.
  - Replace all **19** `.or(...)` calls across `src/lib/agent-auth.ts`, `src/app/api/agents/[agentId]/*`, `src/app/api/retell/{agents,numbers/associate,web-call}`, and `src/app/api/admin/phone-numbers`.
- [x] **1.2 Enforce Per-Tenant Ownership & Quotas on Retell Routes (`C-1`)**
  - Create `src/lib/tenant-ownership.ts` (`getOwnedAgentIds`, `getOwnedPhoneNumbers`, `assertCallAccess`).
  - Lock down `GET/POST /api/retell/calls`, `GET/PATCH /api/retell/calls/[id]`, `POST /api/retell/numbers/associate`, `POST /api/retell/phone-call` (with owned `from_number` + subscription minutes quota + rate limit), `GET /api/retell/phone-numbers`, and `GET/POST /api/retell/llms`.
- [x] **1.3 Fix Migration RLS & Apply Idempotent DB Hardening (`C-2`)**
  - Fix `20260807_create_hot_leads.sql`, `20260825_create_hot_leads_callresults.sql`, `20260728_retell_expansion_tables.sql`, `full_updated_migration.sql`, and `schema.sql`.
  - Create and apply `supabase/migrations/20261207_security_v2_hardening.sql`.

---

## Phase 2 — Server-Side Pricing & Atomic Order Locking (`H-2`, `H-3`)

- [x] **2.1 Server-Side Pricing Allowlist (`H-2`)**
  - `POST /api/checkout`: resolve `stripe_price_id` and `planName` strictly from `public.plans` by `planId`; URL-encode `planId`.
  - `POST /api/telnyx/checkout`: ignore client `cost`; compute price strictly server-side.
- [x] **2.2 Atomic Race-Condition Protection (`H-3`)**
  - Add partial unique indexes on `phone_orders (customer_reference)` (`STRIPE:%`) and `phone_orders (user_id) WHERE is_free_initial = true`.
  - `telnyx/checkout/confirm` & `telnyx/checkout` (free first number): insert `pending` row **before** calling Telnyx so Postgres `23505` atomically blocks duplicate/parallel orders.

---

## Phase 3 — Dependency Upgrades & CVE Fixes (`H-1`)

- [x] **3.1 Upgrade direct vulnerable dependencies:** `next` (> `16.4.4`), `nodemailer` (> `10.1.3`), `axios` (> `1.19.0`).
- [x] **3.2 Run `npm audit fix`** for transitive advisories (`cross-spawn`, `ws`, `form-data`, `sharp`, `nanoid`, `js-yaml`, `dompurify`, `follow-redirects`, etc.).
- [x] **3.3 Verify `tsc --noEmit`, `npm run build`, and `npm audit`.** *(Next.js 16.5.1, nodemailer 10.6.4, axios 1.22.0; 0 non-zod prod advisories remaining; `zod` v4 major upgrade scheduled separately.)*

---

## Phase 4 — Session Revocation, Verified Free Trials & Auth Hardening (`H-5`, `H-6`, `M-1`, `M-2`, `M-4`)

- [x] **4.1 Server-Side Session Revocation (`H-5`)**
  - Add `users.token_version` (`DEFAULT 1`), embed `tv` in JWTs, verify `tv` + `is_active` + fresh `role` in `verifyRequestJwt`.
  - Increment `token_version` on logout, password change, role change, and account disable.
- [x] **4.2 Verified Free-Trial Signup & Token Expiry (`H-6`, `M-4`)**
  - Add `users.email_verification_expires_at` (`+24h`).
  - Create free-trial users with `is_email_verified: false` and grant 30-day trial minutes only upon verified confirmation in `POST /api/auth/verify-email/confirm` (rate-limited, no token logging, `.maybeSingle()`).
- [x] **4.3 Login Hardening (`M-1`)**
  - Replace `.ilike("email", ...)` with exact `.eq("email", ...)` in login & register.
  - Normalize timing with dummy `bcrypt.compare` and unify invalid/disabled error messages.
  - Add per-account lockout (`failed_login_attempts`, `locked_until`) and fix spoofable `X-Forwarded-For` IP extraction.
- [x] **4.4 Staff Account-Takeover Controls & Audit Trail (`M-2`)**
  - Create `public.admin_audit_logs` table and log all admin user/customer/password/role edits.
  - Restrict customer email/password changes to `super_admin` & `admin` only; unify `ROLE_PRIORITY` & role lists; validate `resellerId` and `commissionRate`.

---

## Phase 5 — Database Access Model, Security Headers, Webhooks & Low-Severity Hardening (`M-3`, `M-5`, `M-6`, `L-1`, `L-2`, `L-3`)

- [x] **5.1 Remove Browser Direct Supabase Queries & Server Anon Fallback (`M-5`)**
  - Make `createServerSupabaseClient()` throw if `SUPABASE_SERVICE_ROLE_KEY` is missing (no anon fallback).
  - Route the 4 browser files (`use-dashboard-query.ts`, `use-recordings-query.ts`, `adminUsersService.ts`, `call-logs-service.ts`) through authenticated `/api/*` endpoints.
- [x] **5.2 Full-Site Security Headers & Hardened CSP (`M-6`)**
  - Expand `src/middleware.ts` matcher to cover landing, pricing, register, verify-email, and `/api/*`.
  - Add `frame-ancestors 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, and tighten `*.callautomate.ai`.
- [x] **5.3 Retell Webhook Signature & Persistent Replay Protection (`M-3`)**
  - Verify official Retell signature scheme (`v=...,d=...`) with 5-minute replay window + DB-backed deduplication (`processed_webhook_events`).
- [x] **5.4 Low-Severity Hardening (`L-1`, `L-2`, `L-3`)**
  - Bound & validate `/api/hot-leads` and `/api/chatbot` (signed session cookie for `chatId`).
  - Return sanitized error messages and scrub PII/tokens/payloads from logs.
  - Constant-time secret checks in `api/billing` & `notify-expiration`, HTML-escape `notify-expiration` email fields, and remove wildcard `*.vercel.app` from `src/utils/url-helper.ts`.

---

## Phase 6 — Persistent Automated Security Tests, Build Verification & Ops Checklist (`L-4`)

- [x] **6.1 Commit `scripts/security-verify.mjs`** covering `C-1` through `L-3`.
- [x] **6.2 Run full verification:** `npx tsc --noEmit`, `npm run build`, `npm audit`, `node scripts/security-verify.mjs` (**34/34 passed**), and Supabase `get_advisors(type: "security")`.
- [x] **6.3 Manual Ops Checklist (`L-4`):** rotate all burned keys (`RETELL_API_KEY`, `AUTH_JWT_SECRET`, `STRIPE_SECRET_KEY`, `TELNYX_API_KEY`, `SMTP_PASS`, webhook secrets), configure Upstash Redis in production, and optionally add CAPTCHA on free-trial signup.
