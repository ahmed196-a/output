import { requireAuth } from "@/lib/jwt-auth";
import { NextResponse } from "next/server";
import { updateLiveCall } from "@/lib/retell-api";
import { updateLiveCallSchema } from "@/lib/validations/retell";
import { assertCallAccess } from "@/lib/tenant-ownership";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;

  try {
    const { id } = await params;
    const correlationId = request.headers.get("x-correlation-id") || undefined;

    const access = await assertCallAccess(auth.payload, id, { correlationId });
    if (!access.allowed || !access.call) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    return NextResponse.json(access.call);
  } catch (error: any) {
    console.error("[GET /api/retell/calls/[id]]", error);
    return NextResponse.json(
      { error: "Failed to fetch call details" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuth(request);
  if (auth.error) return auth.error;

  try {
    const { id } = await params;
    const body = await request.json();
    const validation = updateLiveCallSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ error: "Invalid update payload" }, { status: 400 });
    }

    const correlationId = request.headers.get("x-correlation-id") || undefined;

    const access = await assertCallAccess(auth.payload, id, { correlationId });
    if (!access.allowed) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const result = await updateLiveCall(id, validation.data, { correlationId });
    return NextResponse.json(result);
  } catch (error: any) {
    console.error("[PATCH /api/retell/calls/[id]]", error);
    return NextResponse.json(
      { error: "Failed to update live call" },
      { status: 500 }
    );
  }
}
