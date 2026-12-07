import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import crypto from "crypto";

const REPLAY_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Verifies Retell AI's official `x-retell-signature` header format:
 *   `v=<timestamp_ms>,d=<hmac_sha256_hex>`
 * where HMAC-SHA256 is computed over `rawBody + timestamp` using the Retell API key
 * (or explicit `RETELL_WEBHOOK_SECRET` override).
 *
 * Enforces a 5-minute timestamp replay window and constant-time digest comparison.
 */
function verifyRetellSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;

  const match = /^v=(\d+),d=([a-fA-F0-9]+)$/.exec(signatureHeader.trim());
  if (!match) return false;

  const [, timestampStr, digestHex] = match;
  const timestampMs = Number(timestampStr);
  if (!Number.isFinite(timestampMs)) return false;

  // Reject stale or far-future timestamps (5-minute replay window)
  if (Math.abs(Date.now() - timestampMs) > REPLAY_WINDOW_MS) {
    return false;
  }

  try {
    const expectedHex = crypto
      .createHmac("sha256", secret)
      .update(rawBody + timestampStr)
      .digest("hex");

    const sigBuf = Buffer.from(digestHex.toLowerCase(), "utf8");
    const expBuf = Buffer.from(expectedHex.toLowerCase(), "utf8");
    if (sigBuf.length !== expBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signature = request.headers.get("x-retell-signature");
    // Retell signs webhooks with the account's Retell API key (or explicit override if configured)
    const secret = process.env.RETELL_WEBHOOK_SECRET || process.env.RETELL_API_KEY || "";

    if (!secret) {
      console.error("[/api/retell/webhook] Missing RETELL_WEBHOOK_SECRET / RETELL_API_KEY.");
      return NextResponse.json({ error: "Webhook verification not configured" }, { status: 500 });
    }

    if (!verifyRetellSignature(rawBody, signature, secret)) {
      return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
    }

    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const event = String(payload.event || "unknown");
    const call = payload.call || {};
    const callId = call.call_id;

    if (!callId) {
      return NextResponse.json({ status: "ignored_no_call_id" });
    }

    // Deterministic event ID (no Date.now()!) for cross-instance DB replay deduplication
    const bodyHash = crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24);
    const eventId =
      typeof payload.event_id === "string" && payload.event_id.trim()
        ? `retell:${payload.event_id.trim()}`
        : `retell:${event}:${callId}:${bodyHash}`;

    const supabase = createServerSupabaseClient();

    // Persistent DB-backed deduplication via primary key on `processed_webhook_events`
    const { error: dedupErr } = await supabase
      .from("processed_webhook_events")
      .insert({ event_id: eventId, source: "retell" });

    if (dedupErr) {
      if (dedupErr.code === "23505") {
        return NextResponse.json({ status: "already_processed" });
      }
      console.error("[/api/retell/webhook] Dedup insert error:", dedupErr.code);
    }

    switch (event) {
      case "call_started": {
        await supabase.from("call_logs").upsert(
          {
            retell_call_id: callId,
            retell_agent_id: call.agent_id || "unknown",
            call_status: "ongoing",
            start_timestamp: call.start_timestamp || Date.now(),
            from_number: call.from_number || null,
            to_number: call.to_number || null,
            raw_payload: payload,
          },
          { onConflict: "retell_call_id" }
        );
        break;
      }

      case "call_ended": {
        const durationSeconds =
          call.end_timestamp && call.start_timestamp
            ? Math.round((call.end_timestamp - call.start_timestamp) / 1000)
            : null;

        await supabase.from("call_logs").upsert(
          {
            retell_call_id: callId,
            retell_agent_id: call.agent_id || "unknown",
            call_status: "ended",
            start_timestamp: call.start_timestamp || null,
            end_timestamp: call.end_timestamp || Date.now(),
            duration_seconds: durationSeconds,
            disconnection_reason: call.disconnection_reason || null,
            raw_payload: payload,
          },
          { onConflict: "retell_call_id" }
        );
        break;
      }

      case "transcript_updated": {
        await supabase
          .from("call_logs")
          .update({
            transcript: call.transcript || null,
            transcript_object: call.transcript_object || null,
          })
          .eq("retell_call_id", callId);
        break;
      }

      case "call_analyzed":
      case "recording_ready": {
        const analysis = call.call_analysis || {};
        await supabase
          .from("call_logs")
          .update({
            recording_url: call.recording_url || null,
            call_cost: call.call_cost || null,
            call_analysis: analysis,
          })
          .eq("retell_call_id", callId);
        break;
      }

      default:
        await supabase.from("call_logs").upsert(
          {
            retell_call_id: callId,
            retell_agent_id: call.agent_id || "unknown",
            raw_payload: payload,
          },
          { onConflict: "retell_call_id" }
        );
        break;
    }

    return NextResponse.json({ status: "success", event, call_id: callId });
  } catch (error: any) {
    console.error("[/api/retell/webhook] Processing error:", error);
    return NextResponse.json({ error: "Webhook handling failed" }, { status: 500 });
  }
}
