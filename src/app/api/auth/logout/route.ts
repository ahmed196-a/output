// src/app/api/auth/logout/route.ts
import { NextRequest, NextResponse } from "next/server";
import { verifyRequestJwt } from "@/lib/jwt-auth";
import { revokeUserSessions } from "@/lib/admin-audit";

function clearAuthCookies(response: NextResponse): NextResponse {
  const configuredName = process.env.NEXT_PUBLIC_AUTH_COOKIE_NAME || "voiceos_auth_token";
  const cookieNames = ["token", configuredName, "voiceos_auth_token", "access_token"];

  for (const name of cookieNames) {
    response.cookies.set(name, "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
  }

  return response;
}

async function handleLogout(req: NextRequest): Promise<NextResponse> {
  // Revoke server-side session token_version so stolen JWTs become invalid immediately
  try {
    const payload = await verifyRequestJwt(req);
    if (payload?.sub) {
      await revokeUserSessions(payload.sub);
    }
  } catch {
    // Still clear cookies even if token was already expired/invalid
  }

  const response = NextResponse.json({ success: true });
  return clearAuthCookies(response);
}

export async function POST(req: NextRequest) {
  return handleLogout(req);
}

export async function GET(req: NextRequest) {
  return handleLogout(req);
}
