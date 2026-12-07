// src/app/api/billing/route.ts
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";

function safeBearerMatch(authHeader: string | null, expectedSecret: string): boolean {
  if (!authHeader || !expectedSecret) return false;
  const expected = `Bearer ${expectedSecret}`;
  const a = Buffer.from(authHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const webhookSecret = process.env.WEBHOOK_SECRET_KEY;

  if (!webhookSecret) {
    console.error("[api/billing Webhook] WEBHOOK_SECRET_KEY is not configured.");
    return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
  }

  if (!safeBearerMatch(authHeader, webhookSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await req.json();
    return NextResponse.json({
      success: true,
      message: "Webhook received successfully",
    });
  } catch {
    return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
  }
}
