import { createClient } from "@supabase/supabase-js";

/**
 * Server-only Supabase client.
 * Requires SUPABASE_SERVICE_ROLE_KEY (never silently falls back to the public anon key).
 * NEVER import this file in client components.
 */
export function createServerSupabaseClient() {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL;

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      "CRITICAL: Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY env vars."
    );
  }

  return createClient(url, serviceKey, {
    auth: { persistSession: false },
  });
}

/**
 * Server-only Supabase client for CDRs (Call Detail Records) table.
 */
export function createCdrsServerSupabaseClient() {
  return createServerSupabaseClient();
}
