import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { SignJWT } from "jose";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { JWT_SECRET } from "@/lib/jwt-auth";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request-ip";
import { z } from "zod";

const SESSION_HOURS = Math.min(
  8,
  Math.max(1, Number(process.env.NEXT_PUBLIC_AUTH_SESSION_DURATION_HOURS ?? 8))
);

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

// Pre-computed bcrypt hash (cost 12) for constant-time dummy verification on unknown emails
const DUMMY_PASSWORD_HASH =
  "$2a$12$C6UzMDM.H6dfI/f/IKcEeO7e9J7uB6M0g3hN6S9K8jJ7f5o5E7L2W";

const loginSchema = z.object({
  email: z
    .string()
    .email("Invalid email format")
    .max(255, "Email is too long")
    .toLowerCase()
    .trim(),
  password: z
    .string()
    .min(1, "Password is required")
    .max(72, "Password is too long"),
});

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ status: "ok", message: "Login API endpoint is active." });
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const limitResult = await rateLimit(`login:${ip}`, 10, 60000);

  if (!limitResult.success) {
    const retryAfter = Math.ceil((limitResult.resetTime - Date.now()) / 1000);
    return new NextResponse(
      JSON.stringify({ error: "Too many login attempts. Please try again later." }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(retryAfter),
        },
      }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));

    const validation = loginSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 400 }
      );
    }

    const { email, password } = validation.data;
    const supabase = createServerSupabaseClient();

    // Exact match on normalized lowercase email (avoids ILIKE %/_ wildcard matching)
    const { data: user, error } = await supabase
      .from("users")
      .select(
        "id, email, full_name, role, tenant_id, password_hash, is_active, is_email_verified, email_verification_token, token_version, failed_login_attempts, locked_until"
      )
      .eq("email", email)
      .maybeSingle();

    if (error || !user) {
      // Constant-time mitigation against timing-based account enumeration
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    // Check per-account lockout window
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      return NextResponse.json(
        { error: "Too many failed login attempts. Please try again later." },
        { status: 429 }
      );
    }

    // Always run bcrypt comparison before checking is_active to prevent account/status enumeration
    const passwordValid = await bcrypt.compare(password, user.password_hash);

    if (!passwordValid || !user.is_active) {
      if (!passwordValid) {
        const nextFailed = Number(user.failed_login_attempts ?? 0) + 1;
        const lockUpdate: Record<string, unknown> = {
          failed_login_attempts: nextFailed,
        };
        if (nextFailed >= MAX_FAILED_ATTEMPTS) {
          lockUpdate.locked_until = new Date(
            Date.now() + LOCKOUT_MINUTES * 60 * 1000
          ).toISOString();
          lockUpdate.failed_login_attempts = 0;
        }
        await supabase.from("users").update(lockUpdate).eq("id", user.id);
      }

      // Return identical 401 for wrong password and disabled accounts (prevents enumeration)
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    // Enforce email verification for accounts with a pending verification token (newly registered accounts)
    if (!user.is_email_verified && user.email_verification_token) {
      return NextResponse.json(
        { error: "Please verify your email address before signing in." },
        { status: 403 }
      );
    }

    // Reset failed login counter on successful login
    if (Number(user.failed_login_attempts ?? 0) > 0 || user.locked_until) {
      await supabase
        .from("users")
        .update({ failed_login_attempts: 0, locked_until: null })
        .eq("id", user.id);
    }

    const tokenVersion = Number(user.token_version ?? 1);
    const expiresAt = Date.now() + SESSION_HOURS * 60 * 60 * 1000;

    // Sign JWT with live token_version (`tv`) embedded for immediate server-side revocation
    const accessToken = await new SignJWT({
      sub: user.id,
      email: user.email,
      role: user.role,
      tenantId: user.tenant_id ?? null,
      tv: tokenVersion,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(`${SESSION_HOURS}h`)
      .sign(JWT_SECRET);

    const response = NextResponse.json({
      expiresAt,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        tenantId: user.tenant_id ?? null,
        isEmailVerified: user.is_email_verified ?? false,
      },
    });

    response.cookies.set("token", accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_HOURS * 60 * 60,
    });

    return response;
  } catch (err) {
    console.error("[/api/auth/login]", err);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}
