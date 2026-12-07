-- Security Hardening Migration v2 (2026-12-07)
-- Covers: C-2 (idempotent RLS), H-3 (atomic order locking), H-5 (session revocation),
-- H-6/M-1/M-4 (verification expiry & login lockout), M-2 (admin audit logs), M-3 (webhook dedup).

-- 1. C-2: Idempotent RLS enforcement on hot_leads, hot_leads_callresults, and any retell_* tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'hot_leads',
    'hot_leads_callresults',
    'retell_phone_numbers',
    'retell_llms',
    'retell_knowledge_bases',
    'retell_voice_cache',
    'retell_batch_calls',
    'retell_tests',
    'retell_call_analysis',
    'retell_audit_logs'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    END IF;
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Allow public insert to hot_leads" ON public.hot_leads;
DROP POLICY IF EXISTS "Allow service role full access on hot_leads" ON public.hot_leads;
DROP POLICY IF EXISTS "Allow public insert to hot_leads_callresults" ON public.hot_leads_callresults;
DROP POLICY IF EXISTS "Allow service role full access on hot_leads_callresults" ON public.hot_leads_callresults;
DROP POLICY IF EXISTS "Allow authenticated read on hot_leads_callresults" ON public.hot_leads_callresults;
DROP POLICY IF EXISTS "users_update_own_profile" ON public.users;

-- 2. H-3: Atomic race-condition protection on public.phone_orders
ALTER TABLE public.phone_orders
  ADD COLUMN IF NOT EXISTS is_free_initial BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS phone_orders_stripe_ref_uidx
  ON public.phone_orders (customer_reference)
  WHERE customer_reference LIKE 'STRIPE:%';

CREATE UNIQUE INDEX IF NOT EXISTS phone_orders_free_initial_user_uidx
  ON public.phone_orders (user_id)
  WHERE is_free_initial = true;

-- 3. H-5, H-6, M-1, M-4: Session revocation, email verification expiry, and account lockout on public.users
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS email_verification_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- 4. M-2: Immutable admin audit logs (service_role only)
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_user_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor ON public.admin_audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_target ON public.admin_audit_logs(target_user_id);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created ON public.admin_audit_logs(created_at DESC);
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

-- 5. M-3: Persistent webhook event deduplication (service_role only)
CREATE TABLE IF NOT EXISTS public.processed_webhook_events (
  event_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_processed_webhook_events_processed_at
  ON public.processed_webhook_events(processed_at);
ALTER TABLE public.processed_webhook_events ENABLE ROW LEVEL SECURITY;
