// src/app/api/billing/route.ts
import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const webhookSecret = process.env.WEBHOOK_SECRET_KEY;

  if (!webhookSecret) {
    console.error("[api/billing Webhook] WEBHOOK_SECRET_KEY is not configured.");
    return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
  }

  if (authHeader !== `Bearer ${webhookSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    console.log("[api/billing Webhook] Authenticated webhook request received.");

    return NextResponse.json({
      success: true,
      message: "Webhook received successfully",
    });
  } catch (err: any) {
    console.error("[api/billing Webhook] Error processing webhook:", err);
    return NextResponse.json({ error: err?.message || "Internal server error" }, { status: 500 });
  }
}
