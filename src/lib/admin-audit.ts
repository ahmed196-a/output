import { createServerSupabaseClient } from "@/lib/supabase-server";

export interface AdminAuditEntry {
  actorId: string;
  actorRole: string;
  action: string;
  targetUserId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

/**
 * Writes an immutable audit record to `public.admin_audit_logs`.
 * Failures are logged server-side without crashing the calling handler.
 */
export async function recordAdminAudit(entry: AdminAuditEntry): Promise<void> {
  try {
    const supabase = createServerSupabaseClient();
    const { error } = await supabase.from("admin_audit_logs").insert({
      actor_id: entry.actorId,
      actor_role: entry.actorRole,
      action: entry.action,
      target_user_id: entry.targetUserId ?? null,
      metadata: entry.metadata ?? {},
      ip_address: entry.ipAddress ?? null,
    });
    if (error) {
      console.error("[admin-audit] Failed to persist audit log:", error.code);
    }
  } catch (err) {
    console.error("[admin-audit] Unexpected error recording audit log:", err);
  }
}

/**
 * Increments a user's `token_version` so all previously issued JWTs are immediately revoked.
 */
export async function revokeUserSessions(userId: string): Promise<number | null> {
  try {
    const supabase = createServerSupabaseClient();
    const { data: user } = await supabase
      .from("users")
      .select("token_version")
      .eq("id", userId)
      .maybeSingle();

    const nextVersion = Number(user?.token_version ?? 1) + 1;
    await supabase
      .from("users")
      .update({
        token_version: nextVersion,
        updated_at: new Date().toISOString(),
      })
      .eq("id", userId);

    return nextVersion;
  } catch (err) {
    console.error("[revokeUserSessions] Error incrementing token_version:", err);
    return null;
  }
}
