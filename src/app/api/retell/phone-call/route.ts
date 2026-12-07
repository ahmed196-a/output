import { requireAuth } from "@/lib/jwt-auth";
import { NextResponse } from "next/server";
import { createRetellPhoneCall } from "@/lib/retell-api";
import { createPhoneCallSchema } from "@/lib/validations/retell";
import { canAccessAgent } from "@/lib/agent-auth";
import {
  canAccessPhoneNumber,
  checkOutboundCallQuota,
} from "@/lib/tenant-ownership";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;

  // Per-user outbound call rate limit (10 calls / minute)
  const limitResult = await rateLimit(`phone-call:${auth.payload.sub}`, 10, 60000);
  if (!limitResult.success) {
    return NextResponse.json(
      { error: "Too many outbound call requests. Please try again shortly." },
      { status: 429 }
    );
  }

  try {
    const body = await request.json();
    const validation = createPhoneCallSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: "Invalid phone call request" }, { status: 400 });
    }

    const { from_number, override_agent_id } = validation.data;

    // 1. Verify caller owns the outbound caller ID (`from_number`)
    if (!(await canAccessPhoneNumber(auth.payload, from_number))) {
      return NextResponse.json(
        { error: "Forbidden: You do not own the specified from_number." },
        { status: 403 }
      );
    }

    // 2. Verify caller owns `override_agent_id` if provided
    if (override_agent_id && !(await canAccessAgent(auth.payload, override_agent_id))) {
      return NextResponse.json(
        { error: "Forbidden: You do not have access to the specified agent." },
        { status: 403 }
      );
    }

    // 3. Enforce active subscription & remaining AI minutes quota
    const quota = await checkOutboundCallQuota(auth.payload);
    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.reason || "Outbound call quota exceeded." },
        { status: 403 }
      );
    }

    const idempotencyKey = request.headers.get("idempotency-key") || undefined;
    const correlationId = request.headers.get("x-correlation-id") || undefined;

    const result = await createRetellPhoneCall(validation.data, {
      idempotencyKey,
      correlationId,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error: any) {
    console.error("[POST /api/retell/phone-call]", error);
    return NextResponse.json(
      { error: "Failed to trigger outbound phone call" },
      { status: 500 }
    );
  }
}
