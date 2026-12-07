import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { JWT_SECRET } from "@/lib/jwt-secret";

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
  "/phone-numbers",
  "/knowledge",
  "/voices",
  "/analytics",
];
const ADMIN_PROTECTED = ["/admin"];
const RESELLER_PROTECTED = ["/reseller"];

function matchesPrefix(pathname: string, prefixes: string[]) {
  return prefixes.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

function addSecurityHeaders(response: NextResponse, nonceValue: string, isApi: boolean): NextResponse {
  response.headers.set("X-DNS-Prefetch-Control", "on");
  response.headers.set(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains; preload"
  );
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)");

  if (isApi) {
    response.headers.set(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    return response;
  }

  const isDev = process.env.NODE_ENV === "development";
  const scriptCsp = `'self' 'nonce-${nonceValue}' https://js.stripe.com${isDev ? " 'unsafe-eval'" : ""}`;

  const cspHeader = `
    default-src 'self';
    script-src ${scriptCsp};
    style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
    img-src 'self' blob: data: https://*.stripe.com https://flagcdn.com https://*.flagcdn.com https://images.unsplash.com;
    font-src 'self' https://fonts.gstatic.com;
    frame-src 'self' https://js.stripe.com;
    frame-ancestors 'self';
    object-src 'none';
    base-uri 'self';
    form-action 'self';
    media-src 'self' blob: data: https://*.retellai.com https://api.retellai.com https://*.s3.amazonaws.com https://*.s3.us-west-2.amazonaws.com https://retell-ai-call-recording.s3.us-west-2.amazonaws.com https://*.supabase.co;
    connect-src 'self' https://api.stripe.com https://api.retellai.com https://*.retellai.com https://*.supabase.co https://callautomate.ai https://www.callautomate.ai https://app.callautomate.ai https://n8n-dev.callautomate.ai https://*.s3.amazonaws.com https://*.s3.us-west-2.amazonaws.com;
  `.replace(/\s{2,}/g, " ").trim();
  response.headers.set("Content-Security-Policy", cspHeader);

  return response;
}

export async function middleware(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);

  const { pathname, searchParams } = request.nextUrl;
  const isApi = pathname.startsWith("/api/") || pathname === "/api";

  // API routes handle their own JWT/DB authentication; apply security headers cleanly
  if (isApi) {
    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    return addSecurityHeaders(response, nonce, true);
  }

  const isUserRoute = matchesPrefix(pathname, USER_PROTECTED);
  const isAdminRoute = matchesPrefix(pathname, ADMIN_PROTECTED);
  const isResellerRoute = matchesPrefix(pathname, RESELLER_PROTECTED);
  const isLoginRoute = pathname.startsWith("/auth/login");

  // Only parse/verify JWT on protected or login routes
  if (isUserRoute || isAdminRoute || isResellerRoute || isLoginRoute) {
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

    // 1. Unauthenticated trying to access protected routes → redirect to login
    if ((isUserRoute || isAdminRoute || isResellerRoute) && !hasSession) {
      const loginUrl = new URL("/auth/login", request.url);
      loginUrl.searchParams.set("next", pathname);
      return addSecurityHeaders(NextResponse.redirect(loginUrl), nonce, false);
    }

    // 1b. Authenticated non-admin trying to access /admin/* → redirect to dashboard
    if (isAdminRoute && hasSession && (!userRole || !ADMIN_ROLES.has(userRole))) {
      return addSecurityHeaders(NextResponse.redirect(new URL("/dashboard", request.url)), nonce, false);
    }

    // 1c. Authenticated non-reseller/non-admin trying to access /reseller/* → redirect to dashboard
    if (isResellerRoute && hasSession && userRole !== "reseller" && (!userRole || !ADMIN_ROLES.has(userRole))) {
      return addSecurityHeaders(NextResponse.redirect(new URL("/dashboard", request.url)), nonce, false);
    }

    // 2. Handling /auth/login route
    if (isLoginRoute) {
      const reason = searchParams.get("reason");
      if (reason === "session_expired" || reason === "logout") {
        const response = NextResponse.next({
          request: { headers: requestHeaders },
        });
        const rawNames = ["token", configuredName, "voiceos_auth_token", "access_token"];
        for (const name of rawNames) {
          response.cookies.set(name, "", { path: "/", maxAge: 0 });
        }
        return addSecurityHeaders(response, nonce, false);
      }

      if (hasSession) {
        const nextParam = searchParams.get("next");
        const safeNext =
          nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//") && !nextParam.startsWith("/\\")
            ? nextParam
            : null;
        const defaultDest =
          userRole && ADMIN_ROLES.has(userRole)
            ? "/admin/agents"
            : userRole === "reseller"
            ? "/reseller"
            : "/dashboard";
        const dest = safeNext ?? defaultDest;
        return addSecurityHeaders(NextResponse.redirect(new URL(dest, request.url)), nonce, false);
      }
    }
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  return addSecurityHeaders(response, nonce, false);
}

// M-6: Apply security headers across all pages & API routes (excluding Next.js static assets)
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico)$).*)",
  ],
};
