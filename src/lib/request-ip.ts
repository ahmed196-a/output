import { NextRequest } from "next/server";

/**
 * Extracts a client IP address safely without blindly trusting the leftmost
 * client-spoofable entry in X-Forwarded-For.
 *
 * Priority:
 * 1. Vercel / Cloudflare platform-overwritten headers (`x-vercel-forwarded-for`, `cf-connecting-ip`, `x-real-ip`)
 * 2. Rightmost entry of `x-forwarded-for` (appended by the trusted edge proxy)
 * 3. Fallback `"127.0.0.1"` for local development
 */
export function getClientIp(req: NextRequest | Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.split(",").pop()?.trim();
  if (vercelIp) return vercelIp;

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return "127.0.0.1";
}
