import { createServerSupabaseClient } from "@/lib/supabase-server";
import { JwtPayload, isAdminRole } from "@/lib/jwt-auth";
import { canAccessAgent } from "@/lib/agent-auth";
import { getRetellCall } from "@/lib/retell-api";
import { isValidPhoneNumber, isValidUuid } from "@/lib/validators";

/**
 * Returns `null` for admin roles (unrestricted), or the Set of Retell agent IDs
 * (and local agent UUIDs) owned by or explicitly assigned to `payload.sub`.
 */
export async function getOwnedAgentIds(
  payload: JwtPayload
): Promise<Set<string> | null> {
  if (isAdminRole(payload.role)) return null;

  const supabase = createServerSupabaseClient();
  const owned = new Set<string>();

  const [{ data: createdAgents }, { data: accessRows }] = await Promise.all([
    supabase
      .from("agents")
      .select("id, retell_agent_id")
      .eq("created_by", payload.sub),
    supabase
      .from("user_agent_access")
      .select("agent_id")
      .eq("user_id", payload.sub),
  ]);

  for (const row of createdAgents || []) {
    if (row.id) owned.add(row.id);
    if (row.retell_agent_id) owned.add(row.retell_agent_id);
  }

  const assignedIds = (accessRows || [])
    .map((r: { agent_id: string }) => r.agent_id)
    .filter(Boolean);

  for (const aid of assignedIds) {
    owned.add(aid);
  }

  // Resolve retell_agent_id for any UUIDs stored in user_agent_access
  const assignedUuids = assignedIds.filter((id) => isValidUuid(id));
  if (assignedUuids.length > 0) {
    const { data: assignedAgents } = await supabase
      .from("agents")
      .select("id, retell_agent_id")
      .in("id", assignedUuids);
    for (const row of assignedAgents || []) {
      if (row.id) owned.add(row.id);
      if (row.retell_agent_id) owned.add(row.retell_agent_id);
    }
  }

  return owned;
}

/**
 * Returns `null` for admin roles (unrestricted), or the Set of E.164 phone numbers
 * owned by `payload.sub` in `public.phone_numbers`.
 */
export async function getOwnedPhoneNumbers(
  payload: JwtPayload
): Promise<Set<string> | null> {
  if (isAdminRole(payload.role)) return null;

  const supabase = createServerSupabaseClient();
  const { data: rows } = await supabase
    .from("phone_numbers")
    .select("phone_number")
    .eq("user_id", payload.sub);

  const owned = new Set<string>();
  for (const row of rows || []) {
    if (row.phone_number) owned.add(row.phone_number.trim());
  }
  return owned;
}

/**
 * Verifies whether the caller owns a phone number (admins bypass).
 */
export async function canAccessPhoneNumber(
  payload: JwtPayload,
  phoneNumber: string
): Promise<boolean> {
  if (!payload?.sub || !isValidPhoneNumber(phoneNumber)) return false;
  if (isAdminRole(payload.role)) return true;

  const supabase = createServerSupabaseClient();
  const { data } = await supabase
    .from("phone_numbers")
    .select("id")
    .eq("phone_number", phoneNumber.trim())
    .eq("user_id", payload.sub)
    .maybeSingle();

  return Boolean(data);
}

/**
 * Verifies whether the caller has access to a Retell call by fetching the call
 * and checking ownership of its `agent_id` (and `from_number` fallback).
 */
export async function assertCallAccess(
  payload: JwtPayload,
  callId: string,
  options?: { correlationId?: string }
): Promise<{ allowed: boolean; call?: any }> {
  if (!payload?.sub || !callId || !/^[a-zA-Z0-9_-]{4,128}$/.test(callId.trim())) {
    return { allowed: false };
  }

  const callData = await getRetellCall(callId.trim(), options);
  if (isAdminRole(payload.role)) {
    return { allowed: true, call: callData };
  }

  const agentId = callData?.agent_id;
  if (agentId && (await canAccessAgent(payload, agentId))) {
    return { allowed: true, call: callData };
  }

  const fromNum = callData?.from_number;
  if (fromNum && (await canAccessPhoneNumber(payload, fromNum))) {
    return { allowed: true, call: callData };
  }

  return { allowed: false };
}

/**
 * Checks whether a non-admin user has an active subscription with remaining minutes
 * before placing outbound calls.
 */
export async function checkOutboundCallQuota(
  payload: JwtPayload
): Promise<{ allowed: boolean; reason?: string }> {
  if (isAdminRole(payload.role)) return { allowed: true };

  const supabase = createServerSupabaseClient();
  const { data: user } = await supabase
    .from("users")
    .select("active_subscription_id")
    .eq("id", payload.sub)
    .maybeSingle();

  if (!user?.active_subscription_id) {
    return { allowed: false, reason: "An active subscription is required to place outbound calls." };
  }

  const { data: sub } = await supabase
    .from("subscriptions")
    .select("status, ends_at, minutes_used, total_minutes_snapshot")
    .eq("id", user.active_subscription_id)
    .eq("user_id", payload.sub)
    .maybeSingle();

  if (!sub || sub.status !== "active") {
    return { allowed: false, reason: "Your subscription is not active." };
  }

  if (sub.ends_at && new Date(sub.ends_at).getTime() < Date.now()) {
    return { allowed: false, reason: "Your subscription has expired." };
  }

  const used = Number(sub.minutes_used ?? 0);
  const total = Number(sub.total_minutes_snapshot ?? 0);
  if (total > 0 && used >= total) {
    return { allowed: false, reason: "Monthly AI call minutes quota exceeded." };
  }

  return { allowed: true };
}
