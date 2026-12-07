#!/usr/bin/env node
/**
 * Automated Security Verification Suite (v2)
 * Verifies all findings from the Dec 3 & Dec 4, 2026 security audits.
 *
 * Usage:
 *   node scripts/security-verify.mjs              # Static + DB checks (+ live HTTP if server on :3000)
 *   BASE_URL=http://localhost:3000 node scripts/security-verify.mjs
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { SignJWT } from "jose";
import { createClient } from "@supabase/supabase-js";

const ROOT = process.cwd();
const BASE_URL = process.env.BASE_URL || "http://localhost:3000";

function loadEnvLocal() {
  const envPath = path.join(ROOT, ".env.local");
  const map = {};
  if (!fs.existsSync(envPath)) return map;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)\s*$/);
    if (m) {
      map[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return map;
}

const ENV = { ...loadEnvLocal(), ...process.env };

function walkTs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
  }
  return out;
}

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    const res = await fn();
    if (res.pass) {
      passed++;
      console.log(`PASS | ${name} (${res.detail})`);
    } else {
      failed++;
      console.error(`FAIL | ${name} (${res.detail})`);
    }
  } catch (err) {
    failed++;
    console.error(`FAIL | ${name} (Exception: ${err.message})`);
  }
}

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/.*$/gm, "");
}

async function runStaticChecks() {
  console.log("\n=== 1. Static Source Invariants ===");
  const srcFiles = walkTs(path.join(ROOT, "src"));

  await check("H-4: Zero PostgREST .or() string interpolations in src/", async () => {
    const hits = [];
    for (const f of srcFiles) {
      const c = stripComments(fs.readFileSync(f, "utf8"));
      if (/\.or\s*\(/.test(c)) hits.push(path.relative(ROOT, f));
    }
    return { pass: hits.length === 0, detail: hits.length ? hits.join(", ") : "0 hits" };
  });

  await check("M-5: Zero browser imports of @/lib/supabase", async () => {
    const hits = [];
    for (const f of srcFiles) {
      const c = fs.readFileSync(f, "utf8");
      if (/from\s+["']@\/lib\/supabase["']/.test(c)) hits.push(path.relative(ROOT, f));
    }
    return { pass: hits.length === 0, detail: hits.length ? hits.join(", ") : "0 hits" };
  });

  await check("M-5: supabase-server.ts has no anon key fallback", async () => {
    const c = fs.readFileSync(path.join(ROOT, "src/lib/supabase-server.ts"), "utf8");
    const hasAnon = /ANON_KEY/.test(c);
    return { pass: !hasAnon, detail: hasAnon ? "contains ANON_KEY" : "service role only" };
  });

  await check("Phase 1: Zero Google auth / fallbackUser / hardcoded secret / insecure TLS refs", async () => {
    const bad = /GoogleSignInButton|google-auth|getFallbackUserId|sk_test_mock_key|key_d51ed714|default_dev_secret_key|rejectUnauthorized:\s*false/;
    const hits = [];
    for (const f of srcFiles) {
      const c = fs.readFileSync(f, "utf8");
      if (bad.test(c)) hits.push(path.relative(ROOT, f));
    }
    return { pass: hits.length === 0, detail: hits.length ? hits.join(", ") : "0 hits" };
  });

  await check("L-3: url-helper.ts does not allow wildcard *.vercel.app", async () => {
    const c = stripComments(fs.readFileSync(path.join(ROOT, "src/utils/url-helper.ts"), "utf8"));
    const hasWildcard = /\.vercel\.app/.test(c);
    return { pass: !hasWildcard, detail: hasWildcard ? "wildcard found" : "exact allowlist only" };
  });
}

async function runSupabaseChecks() {
  console.log("\n=== 2. Live Supabase Anon RLS Checks (C-2) ===");
  const url = ENV.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) {
    console.log("SKIP | Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY");
    return;
  }

  const sb = createClient(url, anonKey);
  const lockedTables = [
    "users",
    "hot_leads",
    "hot_leads_callresults",
    "burgoo_cdrs",
    "retell_knowledge_bases",
    "admin_audit_logs",
    "processed_webhook_events",
  ];

  for (const tbl of lockedTables) {
    await check(`C-2: Anon key blocked on public.${tbl}`, async () => {
      const { data, error } = await sb.from(tbl).select("*").limit(3);
      const blocked = Boolean(error) || !data || data.length === 0;
      return { pass: blocked, detail: error ? `code=${error.code}` : `rows=${data?.length ?? 0}` };
    });
  }
}

async function runLiveHttpChecks() {
  console.log(`\n=== 3. Live HTTP Checks (${BASE_URL}) ===`);

  try {
    const ping = await fetch(`${BASE_URL}/api/auth/login`);
    if (!ping.ok) {
      console.log(`SKIP | Server at ${BASE_URL} returned ${ping.status}`);
      return;
    }
  } catch {
    console.log(`SKIP | Server not reachable at ${BASE_URL} (start dev/prod server to run live HTTP checks)`);
    return;
  }

  const secret = ENV.AUTH_JWT_SECRET;
  const JWT_SECRET = new TextEncoder().encode(secret);
  const signJwt = async (sub, email, role, tv = 1) =>
    new SignJWT({ sub, email, role, tenantId: null, tv })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(JWT_SECRET);

  // Fetch real owner + super_admin IDs & token_version from DB for accurate live token tests
  const sbAdmin = createClient(ENV.NEXT_PUBLIC_SUPABASE_URL, ENV.SUPABASE_SERVICE_ROLE_KEY);
  const { data: users } = await sbAdmin
    .from("users")
    .select("id, email, role, token_version, is_active")
    .eq("is_active", true);

  const superAdmin = (users || []).find((u) => u.role === "super_admin");
  const owner = (users || []).find((u) => u.role === "owner");

  // Deleted endpoints
  await check("POST /api/auth/google removed -> 404", async () => {
    const r = await fetch(`${BASE_URL}/api/auth/google`, { method: "POST" });
    return { pass: r.status === 404, detail: `status=${r.status}` };
  });
  await check("GET /api/debug-env removed -> 404", async () => {
    const r = await fetch(`${BASE_URL}/api/debug-env`);
    return { pass: r.status === 404, detail: `status=${r.status}` };
  });

  // M-6: Security headers across landing, pricing, register, and API
  for (const p of ["/", "/pricing", "/auth/register", "/api/plans"]) {
    await check(`M-6: Security headers present on ${p}`, async () => {
      const r = await fetch(`${BASE_URL}${p}`);
      const csp = r.headers.get("content-security-policy") || "";
      const hsts = r.headers.get("strict-transport-security") || "";
      const nosniff = r.headers.get("x-content-type-options") || "";
      const ok =
        Boolean(hsts) &&
        nosniff === "nosniff" &&
        csp.includes("frame-ancestors") &&
        (p.startsWith("/api/") ? csp.includes("default-src 'none'") : csp.includes("object-src 'none'"));
      return { pass: ok, detail: `hsts=${Boolean(hsts)} nosniff=${nosniff} csp=${csp.slice(0, 45)}...` };
    });
  }

  // H-5: Stale token_version rejected immediately
  if (owner) {
    const staleToken = await signJwt(owner.id, owner.email, owner.role, 0);
    await check("H-5: Revoked token_version (tv=0) rejected -> 401", async () => {
      const r = await fetch(`${BASE_URL}/api/user/profile`, {
        headers: { Authorization: `Bearer ${staleToken}` },
      });
      return { pass: r.status === 401, detail: `status=${r.status}` };
    });

    const ownerToken = await signJwt(owner.id, owner.email, owner.role, owner.token_version ?? 1);

    // C-1: Cross-tenant Retell isolation
    await check("C-1: Owner cannot associate unowned phone number -> 403", async () => {
      const r = await fetch(`${BASE_URL}/api/retell/numbers/associate`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ phoneNumber: "+15559998888", agentId: "agent_fake1234" }),
      });
      return { pass: r.status === 403, detail: `status=${r.status}` };
    });

    await check("C-1: Owner cannot place outbound call from unowned from_number -> 403", async () => {
      const r = await fetch(`${BASE_URL}/api/retell/phone-call`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ownerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from_number: "+15559998888", to_number: "+15550001111" }),
      });
      return { pass: r.status === 403, detail: `status=${r.status}` };
    });

    await check("C-1: Owner cannot list calls for unowned agent_id -> 403", async () => {
      const r = await fetch(`${BASE_URL}/api/retell/calls?agent_id=agent_notowned1234`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      return { pass: r.status === 403, detail: `status=${r.status}` };
    });

    await check("H-4: PostgREST filter injection in agentId rejected -> 403", async () => {
      const r = await fetch(`${BASE_URL}/api/agents/x,created_by.eq.${owner.id}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      return { pass: r.status === 403, detail: `status=${r.status}` };
    });
  }

  // H-2: Server-side pricing
  await check("H-2: POST /api/checkout rejects unknown planId even with client priceId -> 400", async () => {
    const r = await fetch(`${BASE_URL}/api/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ priceId: "price_attacker", planId: "fake_plan", planName: "enterprise" }),
    });
    return { pass: r.status === 400, detail: `status=${r.status}` };
  });

  await check("H-2: POST /api/checkout rejects free_trial -> 400", async () => {
    const r = await fetch(`${BASE_URL}/api/checkout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planId: "free_trial" }),
    });
    return { pass: r.status === 400, detail: `status=${r.status}` };
  });

  // M-1: Login wildcard & unknown email rejected
  await check("M-1: Login rejects wildcard %@gmail.com -> 400/401", async () => {
    const r = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "%@gmail.com", password: "WrongPassword1!" }),
    });
    return { pass: r.status === 400 || r.status === 401, detail: `status=${r.status}` };
  });

  // M-3: Retell webhook signature format & timestamp window
  await check("M-3: Retell webhook rejects missing signature -> 401", async () => {
    const r = await fetch(`${BASE_URL}/api/retell/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "call_started", call: { call_id: "c1" } }),
    });
    return { pass: r.status === 401, detail: `status=${r.status}` };
  });

  await check("M-3: Retell webhook rejects expired timestamp signature -> 401", async () => {
    const body = JSON.stringify({ event: "call_started", call: { call_id: "c1" } });
    const oldTs = String(Date.now() - 10 * 60 * 1000);
    const secretKey = ENV.RETELL_WEBHOOK_SECRET || ENV.RETELL_API_KEY || "x";
    const digest = crypto.createHmac("sha256", secretKey).update(body + oldTs).digest("hex");
    const r = await fetch(`${BASE_URL}/api/retell/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-retell-signature": `v=${oldTs},d=${digest}`,
      },
      body,
    });
    return { pass: r.status === 401, detail: `status=${r.status}` };
  });

  // M-4: Verification confirm rejects non-UUID & nonexistent UUID
  await check("M-4: verify-email/confirm rejects invalid token -> 400", async () => {
    const r = await fetch(`${BASE_URL}/api/auth/verify-email/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "not-a-uuid" }),
    });
    return { pass: r.status === 400, detail: `status=${r.status}` };
  });

  // L-1 & L-3: Public endpoints & constant-time bearer webhooks
  await check("L-1: /api/hot-leads rejects oversized/invalid payload -> 400", async () => {
    const r = await fetch(`${BASE_URL}/api/hot-leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "A".repeat(200), number: "not-a-phone" }),
    });
    return { pass: r.status === 400, detail: `status=${r.status}` };
  });

  await check("L-3: /api/billing rejects invalid Bearer secret -> 401", async () => {
    const r = await fetch(`${BASE_URL}/api/billing`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong-secret", "Content-Type": "application/json" },
      body: "{}",
    });
    return { pass: r.status === 401, detail: `status=${r.status}` };
  });

  await check("L-3: /api/billing/notify-expiration rejects invalid Bearer secret -> 401", async () => {
    const r = await fetch(`${BASE_URL}/api/billing/notify-expiration`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong-secret", "Content-Type": "application/json" },
      body: "{}",
    });
    return { pass: r.status === 401, detail: `status=${r.status}` };
  });

  // Positive control: Super Admin access works
  if (superAdmin) {
    const adminToken = await signJwt(
      superAdmin.id,
      superAdmin.email,
      superAdmin.role,
      superAdmin.token_version ?? 1
    );
    await check("Control: Super Admin GET /api/admin/agents -> 200", async () => {
      const r = await fetch(`${BASE_URL}/api/admin/agents`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      return { pass: r.status === 200, detail: `status=${r.status}` };
    });
    await check("Control: Super Admin GET /api/recordings -> 200", async () => {
      const r = await fetch(`${BASE_URL}/api/recordings`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      return { pass: r.status === 200, detail: `status=${r.status}` };
    });
  }
}

(async () => {
  await runStaticChecks();
  await runSupabaseChecks();
  await runLiveHttpChecks();
  console.log(`\n========================================`);
  console.log(`SECURITY SUITE SUMMARY: ${passed} passed, ${failed} failed`);
  console.log(`========================================`);
  if (failed > 0) process.exit(1);
})();
