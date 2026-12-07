// src/app/api/admin/customers/[customerId]/route.ts
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { verifyRequestJwt, requireRole, ROLE_PRIORITY } from "@/lib/jwt-auth";
import { recordAdminAudit, revokeUserSessions } from "@/lib/admin-audit";
import { getClientIp } from "@/lib/request-ip";
import { isValidUuid } from "@/lib/validators";

const ALLOWED_ROLES = [
  "owner",
  "super_admin",
  "admin",
  "reseller",
  "operations",
  "support",
  "finance",
] as const;

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ customerId: string }> }
) {
  const { customerId } = await params;

  const payload = await verifyRequestJwt(req);
  if (!payload) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!requireRole(payload, ["super_admin", "admin", "operations", "support", "finance"])) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  if (!isValidUuid(customerId)) {
    return NextResponse.json({ error: "Invalid customerId." }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const { fullName, email, newPassword, isActive, role, resellerId, commissionRate } = body;

  const supabase = createServerSupabaseClient();

  const { data: targetUser, error: targetError } = await supabase
    .from("users")
    .select("id, email, role, is_active")
    .eq("id", customerId)
    .single();

  if (targetError || !targetUser) {
    return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  }

  const actorPriority = ROLE_PRIORITY[payload.role] ?? 0;
  const targetPriority = ROLE_PRIORITY[targetUser.role] ?? 0;

  if (payload.role !== "super_admin" && actorPriority <= targetPriority) {
    return NextResponse.json(
      { error: "Forbidden: Cannot modify an equal or higher-privileged account." },
      { status: 403 }
    );
  }

  // M-2: Restrict sensitive account-takeover fields (email & password) to super_admin and admin only
  const isSensitiveTakeoverChange =
    (email !== undefined && String(email).toLowerCase().trim() !== targetUser.email) ||
    Boolean(newPassword);

  if (isSensitiveTakeoverChange && !requireRole(payload, ["super_admin", "admin"])) {
    return NextResponse.json(
      { error: "Forbidden: Only super_admin or admin can change customer email or password." },
      { status: 403 }
    );
  }

  // Only super_admin may change roles
  if (role !== undefined && role !== targetUser.role && payload.role !== "super_admin") {
    return NextResponse.json(
      { error: "Forbidden: Only super_admin can modify user roles." },
      { status: 403 }
    );
  }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  const changedFields: string[] = [];
  let shouldRevokeSessions = false;

  if (typeof fullName === "string" && fullName.trim()) {
    updates.full_name = fullName.trim().slice(0, 100);
    changedFields.push("full_name");
  }

  if (typeof email === "string" && email.trim()) {
    const newEmail = email.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || newEmail.length > 255) {
      return NextResponse.json({ error: "Invalid email address." }, { status: 400 });
    }
    if (newEmail !== targetUser.email) {
      const { data: existing } = await supabase
        .from("users")
        .select("id")
        .eq("email", newEmail)
        .neq("id", customerId)
        .maybeSingle();
      if (existing) {
        return NextResponse.json({ error: "Email is already in use." }, { status: 409 });
      }
      updates.email = newEmail;
      changedFields.push("email");
      shouldRevokeSessions = true;
    }
  }

  if (typeof isActive === "boolean" && isActive !== targetUser.is_active) {
    updates.is_active = isActive;
    changedFields.push("is_active");
    if (!isActive) shouldRevokeSessions = true;
  }

  if (
    role !== undefined &&
    payload.role === "super_admin" &&
    (ALLOWED_ROLES as readonly string[]).includes(role)
  ) {
    if (role !== targetUser.role) {
      updates.role = role;
      changedFields.push("role");
      shouldRevokeSessions = true;
    }
  }

  // M-2: Validate resellerId against actual reseller users
  if (resellerId !== undefined) {
    if (resellerId === null || resellerId === "") {
      updates.reseller_id = null;
      updates.commission_rate = null;
      changedFields.push("reseller_id");
    } else {
      if (!isValidUuid(resellerId)) {
        return NextResponse.json({ error: "Invalid resellerId format." }, { status: 400 });
      }
      const { data: reseller } = await supabase
        .from("users")
        .select("id, role")
        .eq("id", resellerId)
        .eq("role", "reseller")
        .maybeSingle();
      if (!reseller) {
        return NextResponse.json({ error: "Selected reseller not found." }, { status: 400 });
      }
      updates.reseller_id = resellerId;
      updates.commission_rate = null;
      changedFields.push("reseller_id");
    }
  }

  // M-2: Validate commissionRate (null or 0..100 finite number)
  if (commissionRate !== undefined) {
    if (commissionRate === null || commissionRate === "") {
      updates.commission_rate = null;
      changedFields.push("commission_rate");
    } else {
      const rateNum = Number(commissionRate);
      if (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 100) {
        return NextResponse.json(
          { error: "commissionRate must be a number between 0 and 100." },
          { status: 400 }
        );
      }
      updates.commission_rate = rateNum;
      changedFields.push("commission_rate");
    }
  }

  if (newPassword) {
    if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 72) {
      return NextResponse.json(
        { error: "Password must be between 8 and 72 characters." },
        { status: 400 }
      );
    }
    updates.password_hash = await bcrypt.hash(newPassword, 12);
    changedFields.push("password_hash");
    shouldRevokeSessions = true;
  }

  const { error } = await supabase
    .from("users")
    .update(updates)
    .eq("id", customerId);

  if (error) {
    return NextResponse.json({ error: "Failed to update customer." }, { status: 500 });
  }

  // H-5: Immediately revoke sessions on password reset, role change, email change, or disable
  if (shouldRevokeSessions) {
    await revokeUserSessions(customerId);
  }

  // M-2: Persist immutable admin audit log entry
  await recordAdminAudit({
    actorId: payload.sub,
    actorRole: payload.role,
    action: "admin.customer.update",
    targetUserId: customerId,
    metadata: {
      changedFields,
      newRole: updates.role ?? undefined,
      isActive: updates.is_active ?? undefined,
    },
    ipAddress: getClientIp(req),
  });

  return NextResponse.json({ success: true });
}
