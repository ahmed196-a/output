import type { SupabaseClient } from "@supabase/supabase-js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Retell agent IDs follow `agent_<hex/alphanumeric>` (or custom safe slug without PostgREST delimiters)
const RETELL_AGENT_ID_REGEX = /^agent_[a-zA-Z0-9_-]{4,128}$/;

// E.164 or standard phone number without commas, parentheses, or PostgREST operators
const PHONE_NUMBER_REGEX = /^\+?[0-9]{6,16}$/;

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isValidRetellAgentId(value: unknown): value is string {
  return typeof value === "string" && RETELL_AGENT_ID_REGEX.test(value.trim());
}

export function isValidAgentId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return UUID_REGEX.test(trimmed) || RETELL_AGENT_ID_REGEX.test(trimmed);
}

export function isValidPhoneNumber(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return PHONE_NUMBER_REGEX.test(value.trim());
}

/**
 * Safely looks up an agent row by UUID (`id`) OR `retell_agent_id`
 * using strict format validation and `.eq()` instead of interpolated `.or()`.
 */
export async function findAgentByIdentifier<T = any>(
  supabase: SupabaseClient,
  rawId: string,
  columns = "*"
): Promise<T | null> {
  if (!isValidAgentId(rawId)) return null;
  const id = rawId.trim();

  if (isValidUuid(id)) {
    const { data } = await supabase
      .from("agents")
      .select(columns)
      .eq("id", id)
      .maybeSingle();
    if (data) return data as T;
  }

  const { data } = await supabase
    .from("agents")
    .select(columns)
    .eq("retell_agent_id", id)
    .maybeSingle();
  return (data as T) ?? null;
}

/**
 * Safely looks up matching agent rows by UUID (`id`) OR `retell_agent_id`
 * without using string-interpolated PostgREST `.or()`.
 */
export async function findAgentsByIdentifier<T = any>(
  supabase: SupabaseClient,
  rawId: string,
  columns = "id, retell_agent_id, created_by"
): Promise<T[]> {
  if (!isValidAgentId(rawId)) return [];
  const id = rawId.trim();
  const results: T[] = [];

  if (isValidUuid(id)) {
    const { data } = await supabase
      .from("agents")
      .select(columns)
      .eq("id", id)
      .limit(5);
    if (data) results.push(...(data as T[]));
  }

  const { data } = await supabase
    .from("agents")
    .select(columns)
    .eq("retell_agent_id", id)
    .limit(5);
  if (data) results.push(...(data as T[]));

  return results;
}
