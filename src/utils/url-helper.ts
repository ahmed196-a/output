import { NextRequest } from "next/server";

const ALLOWED_PRODUCTION_HOSTS = new Set([
  "callautomate.ai",
  "www.callautomate.ai",
  "app.callautomate.ai",
]);

function getExactVercelHost(): string | null {
  const raw = process.env.VERCEL_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAllowedOrigin(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_PRODUCTION_HOSTS.has(host)) return true;
    const exactVercel = getExactVercelHost();
    if (exactVercel && host === exactVercel) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Returns a trusted base application URL without reflecting arbitrary Host/Origin
 * headers or wildcard `*.vercel.app` origins (L-3).
 */
export function getAppBaseUrl(req?: NextRequest): string {
  // 1. Explicit production NEXT_PUBLIC_APP_URL environment variable (if not localhost)
  if (process.env.NEXT_PUBLIC_APP_URL && !process.env.NEXT_PUBLIC_APP_URL.includes("localhost")) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  }

  // 2. Exact Vercel system environment variable (platform-provided, trusted)
  if (process.env.VERCEL_URL) {
    const vercelUrl = process.env.VERCEL_URL.startsWith("http")
      ? process.env.VERCEL_URL
      : `https://${process.env.VERCEL_URL}`;
    if (!vercelUrl.includes("localhost")) {
      return vercelUrl.replace(/\/$/, "");
    }
  }

  // 3. Only accept incoming request origin/host if it matches the exact domain allowlist
  if (req) {
    const origin = req.headers.get("origin");
    if (origin && isAllowedOrigin(origin)) {
      return origin.replace(/\/$/, "");
    }

    const host = req.headers.get("host");
    if (host) {
      const candidate = `https://${host}`;
      if (isAllowedOrigin(candidate)) {
        return candidate.replace(/\/$/, "");
      }
    }
  }

  // 4. Client-side browser window location fallback
  if (typeof window !== "undefined" && window.location.origin) {
    return window.location.origin.replace(/\/$/, "");
  }

  // 5. Default fallback for local development
  return (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
}
