// src/app/api/admin/users/[userId]/change-password/route.ts
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { verifyRequestJwt, requireRole, ROLE_PRIORITY } from "@/lib/jwt-auth";
import { recordAdminAudit, revokeUserSessions } from "@/lib/admin-audit";
import { getClientIp } from "@/lib/request-ip";
import { isValidUuid } from "@/lib/validators";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const { userId } = await params;
  const payload = await verifyRequestJwt(req);

  // M-2: Only super_admin and admin may directly reset another user's password (removed support/finance)
  if (!payload) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!requireRole(payload, ["super_admin", "admin"])) {
    return NextResponse.json(
      { error: "Forbidden: Only super_admin or admin can reset user passwords." },
      { status: 403 }
    );
  }

  if (!isValidUuid(userId)) {
    return NextResponse.json({ error: "Invalid userId" }, { status: 400 });
  }

  const supabase = createServerSupabaseClient();
  const { data: targetUser, error: targetError } = await supabase
    .from("users")
    .select("id, role")
    .eq("id", userId)
    .single();

  if (targetError || !targetUser) {
    return NextResponse.json({ error: "Target user not found." }, { status: 404 });
  }

  const actorPriority = ROLE_PRIORITY[payload.role] ?? 0;
  const targetPriority = ROLE_PRIORITY[targetUser.role] ?? 0;

  if (actorPriority <= targetPriority) {
    return NextResponse.json(
      { error: "Forbidden: Cannot change the password of an equal or senior administrator." },
      { status: 403 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const { newPassword } = body;

  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 72) {
    return NextResponse.json(
      { error: "Password must be between 8 and 72 characters." },
      { status: 400 }
    );
  }

  const newHash = await bcrypt.hash(newPassword, 12);

  const { error } = await supabase
    .from("users")
    .update({ password_hash: newHash, updated_at: new Date().toISOString() })
    .eq("id", userId);

  if (error) {
    return NextResponse.json({ error: "Failed to update password." }, { status: 500 });
  }

  // H-5: Immediately revoke all active sessions of the target user
  await revokeUserSessions(userId);

  // M-2: Write immutable audit log
  await recordAdminAudit({
    actorId: payload.sub,
    actorRole: payload.role,
    action: "admin.user.password_reset",
    targetUserId: userId,
    metadata: { targetRole: targetUser.role },
    ipAddress: getClientIp(req),
  });

  return NextResponse.json({ success: true });
}
