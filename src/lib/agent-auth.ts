import { createServerSupabaseClient } from "@/lib/supabase-server";
import { JwtPayload, isAdminRole } from "@/lib/jwt-auth";
import { isValidAgentId, findAgentsByIdentifier } from "@/lib/validators";

/**
 * Verifies whether the authenticated user is allowed to access or mutate a given agent.
 * Admins have global access; regular users must either have created the agent
 * or have an explicit row in `user_agent_access`.
 *
 * Uses strict identifier validation and `.eq()` queries (no PostgREST `.or()` interpolation).
 */
export async function canAccessAgent(
  payload: JwtPayload,
  agentId: string
): Promise<boolean> {
  if (!payload?.sub || !isValidAgentId(agentId)) return false;
  if (isAdminRole(payload.role)) return true;

  const trimmedId = agentId.trim();
  const supabase = createServerSupabaseClient();

  const agentRows = await findAgentsByIdentifier<{
    id: string;
    retell_agent_id: string | null;
    created_by: string | null;
  }>(supabase, trimmedId, "id, retell_agent_id, created_by");

  const matchingIds = new Set<string>([trimmedId]);
  for (const row of agentRows) {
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
