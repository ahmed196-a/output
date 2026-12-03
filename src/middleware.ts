import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { JWT_SECRET } from "@/lib/jwt-auth";

const AUTH_COOKIE_NAME =
  process.env.NEXT_PUBLIC_AUTH_COOKIE_NAME ?? "voiceos_auth_token";

/**
 * Roles that are allowed inside the /admin section.
 * Matches the AdminRole type in src/types/admin/roles.ts
 */
const ADMIN_ROLES = new Set([
  "super_admin",
  "admin",
  "operations",
  "support",
  "finance",
]);

const USER_PROTECTED = [
  "/dashboard",
  "/agents",
  "/call-logs",
  "/recordings",
  "/billing",
  "/settings",
];
const ADMIN_PROTECTED = ["/admin"];
const RESELLER_PROTECTED = ["/reseller"];

function matchesPrefix(pathname: string, prefixes: string[]) {
  return prefixes.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

function addSecurityHeaders(response: NextResponse, nonceValue: string): NextResponse {
  response.headers.set("X-DNS-Prefetch-Control", "on");
  response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");

  const isDev = process.env.NODE_ENV === "development";
  const scriptCsp = `'self' 'nonce-${nonceValue}' https://js.stripe.com${isDev ? " 'unsafe-eval'" : ""}`;

  const cspHeader = `
    default-src 'self';
    script-src ${scriptCsp};
    style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
    img-src 'self' blob: data: https://*.stripe.com https://flagcdn.com https://*.flagcdn.com https://images.unsplash.com;
    font-src 'self' https://fonts.gstatic.com;
    frame-src 'self' https://js.stripe.com;
    media-src 'self' blob: data: https://*.retellai.com https://api.retellai.com https://*.s3.amazonaws.com https://*.s3.us-west-2.amazonaws.com https://retell-ai-call-recording.s3.us-west-2.amazonaws.com https://*.supabase.co;
    connect-src 'self' https://api.stripe.com https://api.retellai.com https://*.retellai.com https://*.supabase.co https://n8n-dev.callautomate.ai https://*.callautomate.ai https://*.n8n.cloud https://*.s3.amazonaws.com https://*.s3.us-west-2.amazonaws.com;
  `.replace(/\s{2,}/g, " ").trim();
  response.headers.set("Content-Security-Policy", cspHeader);

  return response;
}

export async function middleware(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);

  const { pathname, searchParams } = request.nextUrl;
  
  const configuredName = process.env.NEXT_PUBLIC_AUTH_COOKIE_NAME || "voiceos_auth_token";
  const rawCandidates = [
    request.cookies.get("token")?.value,
    request.cookies.get(configuredName)?.value,
    request.cookies.get("voiceos_auth_token")?.value,
    request.cookies.get("access_token")?.value,
  ].filter(Boolean);

  let hasSession = false;
  let userRole: string | null = null;

  for (const tokenStr of rawCandidates) {
    if (tokenStr && tokenStr !== "1") {
      try {
        const { payload } = await jwtVerify(tokenStr, JWT_SECRET);
        hasSession = true;
        userRole = typeof payload.role === "string" ? payload.role : null;
        break;
      } catch {
        // Continue checking next candidate
      }
    }
  }

  const isUserRoute = matchesPrefix(pathname, USER_PROTECTED);
  const isAdminRoute = matchesPrefix(pathname, ADMIN_PROTECTED);
  const isResellerRoute = matchesPrefix(pathname, RESELLER_PROTECTED);

  // 1. Unauthenticated trying to access protected routes → redirect to login
  if ((isUserRoute || isAdminRoute || isResellerRoute) && !hasSession) {
    const loginUrl = new URL("/auth/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return addSecurityHeaders(NextResponse.redirect(loginUrl), nonce);
  }

  // 1b. Authenticated non-admin trying to access /admin/* → redirect to dashboard
  if (isAdminRoute && hasSession && (!userRole || !ADMIN_ROLES.has(userRole))) {
    return addSecurityHeaders(NextResponse.redirect(new URL("/dashboard", request.url)), nonce);
  }

  // 1c. Authenticated non-reseller/non-admin trying to access /reseller/* → redirect to dashboard
  if (isResellerRoute && hasSession && userRole !== "reseller" && (!userRole || !ADMIN_ROLES.has(userRole))) {
    return addSecurityHeaders(NextResponse.redirect(new URL("/dashboard", request.url)), nonce);
  }

  // 2. Handling /auth/login route
  if (pathname.startsWith("/auth/login")) {
    const reason = searchParams.get("reason");
    if (reason === "session_expired" || reason === "logout") {
      const response = NextResponse.next({
        request: { headers: requestHeaders },
      });
      const rawNames = ["token", configuredName, "voiceos_auth_token", "access_token"];
      for (const name of rawNames) {
        response.cookies.set(name, "", { path: "/", maxAge: 0 });
      }
      return addSecurityHeaders(response, nonce);
    }

    if (hasSession) {
      const nextParam = searchParams.get("next");
      const safeNext =
        nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//") && !nextParam.startsWith("/\\")
          ? nextParam
          : null;
      const defaultDest = userRole && ADMIN_ROLES.has(userRole)
        ? "/admin/agents"
        : userRole === "reseller"
        ? "/reseller"
        : "/dashboard";
      const dest = safeNext ?? defaultDest;
      return addSecurityHeaders(NextResponse.redirect(new URL(dest, request.url)), nonce);
    }
  }

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  return addSecurityHeaders(response, nonce);
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/agents/:path*",
    "/call-logs/:path*",
    "/recordings/:path*",
    "/billing/:path*",
    "/settings/:path*",
    "/admin/:path*",
    "/reseller/:path*",
    "/auth/login",
  ],
};
