import { NextRequest, NextResponse } from "next/server";
import { requireAuth, isAdminRole } from "@/lib/jwt-auth";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { getOwnedAgentIds } from "@/lib/tenant-ownership";

/**
 * GET /api/recordings
 * Server-mediated authenticated endpoint replacing direct browser Supabase queries (M-5).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const supabase = createServerSupabaseClient();
    const isAdmin = isAdminRole(auth.payload.role);

    let query = supabase
      .from("cdrs")
      .select(
        "id, call_id, assistant_id, customer_number, total_seconds, start_datetime, call_recording"
      )
      .not("call_recording", "is", null)
      .neq("call_recording", "")
      .order("start_datetime", { ascending: false })
      .limit(500);

    if (!isAdmin) {
      const ownedAgentIds = await getOwnedAgentIds(auth.payload);
      const candidateIds = new Set<string>(ownedAgentIds ? Array.from(ownedAgentIds) : []);

      // Also include legacy user_assistant_assignments
      const { data: assignments } = await supabase
        .from("user_assistant_assignments")
        .select("assistant_id")
        .eq("user_id", auth.payload.sub);
      for (const row of assignments || []) {
        if (row.assistant_id) candidateIds.add(row.assistant_id);
      }

      const assignedIds = Array.from(candidateIds);
      if (assignedIds.length === 0) {
        return NextResponse.json([]);
      }

      query = query.in("assistant_id", assignedIds);
    }

    const { data: rows, error } = await query;
    if (error) {
      console.error("[GET /api/recordings] DB error:", error.code);
      return NextResponse.json(
        { error: "Failed to fetch recordings." },
        { status: 500 }
      );
    }

    const formatted = (rows ?? []).map((r: any) => ({
      id: r.id,
      callId: r.call_id ?? r.id,
      agentName: r.assistant_id ?? "Unknown",
      customerNumber: r.customer_number ?? "—",
      durationSeconds: r.total_seconds ?? 0,
      createdAt: r.start_datetime ?? "",
      audioUrl: r.call_recording,
    }));

    return NextResponse.json(formatted);
  } catch (err) {
    console.error("[GET /api/recordings] Unexpected error:", err);
    return NextResponse.json(
      { error: "Failed to fetch recordings." },
      { status: 500 }
    );
  }
}
