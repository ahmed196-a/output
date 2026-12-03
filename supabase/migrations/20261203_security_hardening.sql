-- Security Hardening Migration (2026-12-03)
-- 1. Remove permissive public RLS policies on burgoo_cdrs
DROP POLICY IF EXISTS "Allow public/anon read access for POS" ON public.burgoo_cdrs;
DROP POLICY IF EXISTS "Allow insert/update via service role or n8n" ON public.burgoo_cdrs;

-- 2. Revoke PUBLIC / anon / authenticated EXECUTE on internal SECURITY DEFINER functions
REVOKE EXECUTE ON FUNCTION public.calculate_subscription_minutes() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_overage_invoice_update_trigger() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_subscription_expiration_trigger() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_subscription_insert_trigger() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.sync_subscription_overage() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_admin() FROM PUBLIC, anon, authenticated;

-- 3. Lock search_path on functions flagged by Supabase Linter 0011
ALTER FUNCTION public.calculate_subscription_minutes() SET search_path = public, pg_temp;
ALTER FUNCTION public.handle_overage_invoice_update_trigger() SET search_path = public, pg_temp;
ALTER FUNCTION public.handle_subscription_expiration_trigger() SET search_path = public, pg_temp;
ALTER FUNCTION public.handle_subscription_insert_trigger() SET search_path = public, pg_temp;
ALTER FUNCTION public.sync_subscription_overage() SET search_path = public, pg_temp;
ALTER FUNCTION public.set_updated_at() SET search_path = public, pg_temp;
ALTER FUNCTION public.replace_cart_snapshot(text, jsonb) SET search_path = public, pg_temp;
