import { requireAuth } from "@/lib/jwt-auth";
import { NextResponse } from "next/server";
import { listRetellCalls, stopRetellCall } from "@/lib/retell-api";
import { getOwnedAgentIds, assertCallAccess } from "@/lib/tenant-ownership";
import { isValidAgentId } from "@/lib/validators";
import { z } from "zod";

const stopCallPayloadSchema = z.object({
  action: z.literal("stop"),
  call_id: z.string().min(1, "Call ID is required").max(128),
});

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;

  try {
    const { searchParams } = new URL(request.url);
    const requestedAgentId = searchParams.get("agent_id");
    const callType = searchParams.get("call_type");

    const ownedAgentIds = await getOwnedAgentIds(auth.payload);

    // Non-admin users: enforce strict per-tenant call isolation
    if (ownedAgentIds !== null) {
      if (requestedAgentId) {
        if (!isValidAgentId(requestedAgentId) || !ownedAgentIds.has(requestedAgentId.trim())) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
      }
      if (ownedAgentIds.size === 0) {
        return NextResponse.json([]);
      }
    }

    const filter: Record<string, unknown> = {};
    if (requestedAgentId) {
      filter.agent_id = requestedAgentId.trim();
    } else if (ownedAgentIds !== null) {
      filter.agent_id = Array.from(ownedAgentIds);
    }
    if (callType) filter.call_type = callType;

    const correlationId = request.headers.get("x-correlation-id") || undefined;
    const calls = await listRetellCalls(filter, { correlationId });

    // Defense in depth: filter returned calls to owned agents for non-admins
    if (ownedAgentIds !== null && Array.isArray(calls)) {
      const scoped = calls.filter(
        (c: any) => c?.agent_id && ownedAgentIds.has(c.agent_id)
      );
      return NextResponse.json(scoped);
    }

    return NextResponse.json(calls);
  } catch (error: any) {
    console.error("[GET /api/retell/calls]", error);
    return NextResponse.json(
      { error: "Failed to list calls" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;

  try {
    const body = await request.json();
    const validation = stopCallPayloadSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }

    const correlationId = request.headers.get("x-correlation-id") || undefined;

    // Verify caller owns the call's agent before stopping it
    const access = await assertCallAccess(auth.payload, validation.data.call_id, {
      correlationId,
    });
    if (!access.allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const result = await stopRetellCall(validation.data.call_id, { correlationId });
    return NextResponse.json(result);
  } catch (error: any) {
    console.error("[POST /api/retell/calls]", error);
    return NextResponse.json(
      { error: "Failed to stop call" },
      { status: 500 }
    );
  }
}
