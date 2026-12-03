import { createServerSupabaseClient } from "@/lib/supabase-server";
import { JwtPayload, isAdminRole } from "@/lib/jwt-auth";

/**
 * Verifies whether the authenticated user is allowed to access or mutate a given agent.
 * Admins have global access; regular users must either have created the agent
 * or have an explicit row in `user_agent_access`.
 */
export async function canAccessAgent(
  payload: JwtPayload,
  agentId: string
): Promise<boolean> {
  if (!payload?.sub || !agentId) return false;
  if (isAdminRole(payload.role)) return true;

  const supabase = createServerSupabaseClient();

  // Check agents table (matching either UUID id or retell_agent_id)
  const { data: agentRows } = await supabase
    .from("agents")
    .select("id, retell_agent_id, created_by")
    .or(`id.eq.${agentId},retell_agent_id.eq.${agentId}`)
    .limit(5);

  const matchingIds = new Set<string>([agentId]);
  for (const row of agentRows || []) {
    if (row.created_by === payload.sub) return true;
    if (row.id) matchingIds.add(row.id);
    if (row.retell_agent_id) matchingIds.add(row.retell_agent_id);
  }

  // Check explicit user_agent_access assignments
  const { data: accessRows } = await supabase
    .from("user_agent_access")
    .select("agent_id")
    .eq("user_id", payload.sub);

  if (accessRows?.some((r: { agent_id: string }) => matchingIds.has(r.agent_id))) {
    return true;
  }

  return false;
}
