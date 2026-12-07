import { jwtVerify } from "jose";
import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { JWT_SECRET } from "@/lib/jwt-secret";

export { JWT_SECRET };

export const ADMIN_ROLES = [
  "super_admin",
  "admin",
  "operations",
  "support",
  "finance",
] as const;

export const ROLE_PRIORITY: Record<string, number> = {
  super_admin: 40,
  admin: 35,
  operations: 30,
  support: 20,
  finance: 20,
  reseller: 10,
  owner: 5,
  manager: 3,
  member: 1,
  viewer: 0,
  user: 0,
};

export type JwtPayload = {
  sub: string;
  email: string;
  role: string;
  tenantId: string | null;
  tv?: number;
};

/**
 * Verifies the JWT signature/expiry AND validates live account state in `public.users`
 * (`is_active === true`, `token_version === payload.tv`, and returns authoritative live `role`).
 *
 * This guarantees instant session revocation on logout, password reset, demotion, or account disable.
 */
export async function verifyRequestJwt(
  req: NextRequest | Request
): Promise<JwtPayload | null> {
  const candidates: string[] = [];

  // 1. Authorization header token
  const authHeader = req.headers.get("authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) candidates.push(bearer);
  }

  // 2. Cookie tokens (prioritizing HttpOnly "token")
  const configuredName = process.env.NEXT_PUBLIC_AUTH_COOKIE_NAME || "voiceos_auth_token";
  const cookieNames = ["token", configuredName, "voiceos_auth_token", "access_token"];

  if ("cookies" in req && req.cookies && typeof req.cookies.get === "function") {
    for (const name of cookieNames) {
      const val = req.cookies.get(name)?.value;
      if (val && val !== "1" && !candidates.includes(val)) {
        candidates.push(val);
      }
    }
  } else {
    const cookieHeader = req.headers.get("cookie") ?? "";
    if (cookieHeader) {
      const parsed = new Map<string, string>();
      for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx > 0) {
          const k = part.slice(0, idx).trim();
          const v = decodeURIComponent(part.slice(idx + 1).trim());
          parsed.set(k, v);
        }
      }
      for (const name of cookieNames) {
        const val = parsed.get(name);
        if (val && val !== "1" && !candidates.includes(val)) {
          candidates.push(val);
        }
      }
    }
  }

  for (const token of candidates) {
    try {
      const { payload } = await jwtVerify(token, JWT_SECRET);
      if (!payload || typeof payload.sub !== "string") continue;

      const parsed = payload as unknown as JwtPayload;

      // Validate live user status & token_version in Supabase (immediate session revocation)
      const supabase = createServerSupabaseClient();
      const { data: user, error } = await supabase
        .from("users")
        .select("id, email, role, tenant_id, is_active, token_version")
        .eq("id", parsed.sub)
        .maybeSingle();

      if (error || !user || !user.is_active) {
        return null;
      }

      const dbTokenVersion = Number(user.token_version ?? 1);
      // Require `tv` to match current `token_version` (tokens issued before tv rollout must match default 1)
      const tokenVersion = typeof parsed.tv === "number" ? parsed.tv : 1;
      if (tokenVersion !== dbTokenVersion) {
        return null;
      }

      return {
        sub: user.id,
        email: user.email,
        role: user.role, // Always use authoritative DB role so demotions take effect immediately
        tenantId: user.tenant_id ?? null,
        tv: dbTokenVersion,
      };
    } catch {
      // Candidate token failed verification, try next candidate
    }
  }

  return null;
}

export function requireRole(
  payload: JwtPayload | null,
  roles: readonly string[]
): boolean {
  if (!payload) return false;
  return roles.includes(payload.role);
}

export function isAdminRole(role?: string | null): boolean {
  return Boolean(role && (ADMIN_ROLES as readonly string[]).includes(role));
}

export async function requireAuth(
  req: NextRequest | Request
): Promise<{ payload: JwtPayload; error?: never } | { payload?: never; error: NextResponse }> {
  const payload = await verifyRequestJwt(req);
  if (!payload || !payload.sub) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  return { payload };
}

export async function requireAdmin(
  req: NextRequest | Request,
  allowedRoles: readonly string[] = ADMIN_ROLES
): Promise<{ payload: JwtPayload; error?: never } | { payload?: never; error: NextResponse }> {
  const payload = await verifyRequestJwt(req);
  if (!payload || !payload.sub) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  if (!requireRole(payload, allowedRoles)) {
    return {
      error: NextResponse.json({ error: "Forbidden: insufficient permissions." }, { status: 403 }),
    };
  }
  return { payload };
}
