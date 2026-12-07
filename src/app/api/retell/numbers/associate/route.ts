import { requireAuth } from "@/lib/jwt-auth";
import { NextRequest, NextResponse } from "next/server";
import { associatePhoneNumberWithAgent } from "@/lib/retell-api";
import { updateMockNumberAgent } from "@/lib/telnyx-api";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { canAccessAgent } from "@/lib/agent-auth";
import { canAccessPhoneNumber } from "@/lib/tenant-ownership";
import {
  findAgentByIdentifier,
  isValidAgentId,
  isValidPhoneNumber,
} from "@/lib/validators";

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const { phoneNumber, agentId } = body;

    if (!isValidPhoneNumber(phoneNumber)) {
      return NextResponse.json(
        { message: "Valid phoneNumber is required" },
        { status: 400 }
      );
    }
    const cleanPhone = phoneNumber.trim();

    // Verify caller owns this phone number (admins bypass)
    if (!(await canAccessPhoneNumber(auth.payload, cleanPhone))) {
      return NextResponse.json(
        { message: "Forbidden: You do not own this phone number." },
        { status: 403 }
      );
    }

    let targetRetellAgentId: string | null = null;
    const rawAgentId = typeof agentId === "string" ? agentId.trim() : "";

    if (rawAgentId) {
      if (!isValidAgentId(rawAgentId)) {
        return NextResponse.json(
          { message: "Invalid agentId format" },
          { status: 400 }
        );
      }

      if (!(await canAccessAgent(auth.payload, rawAgentId))) {
        return NextResponse.json(
          { message: "Forbidden: You do not have access to this agent." },
          { status: 403 }
        );
      }

      const supabase = createServerSupabaseClient();
      const dbAgent = await findAgentByIdentifier<{ retell_agent_id: string | null }>(
        supabase,
        rawAgentId,
        "retell_agent_id"
      );
      targetRetellAgentId = dbAgent?.retell_agent_id || rawAgentId;
    }

    const result = await associatePhoneNumberWithAgent(cleanPhone, targetRetellAgentId);
    updateMockNumberAgent(cleanPhone, targetRetellAgentId || undefined);

    try {
      const supabase = createServerSupabaseClient();
      await supabase
        .from("phone_numbers")
        .update({
          retell_agent_id: targetRetellAgentId || null,
          updated_at: new Date().toISOString(),
        })
        .eq("phone_number", cleanPhone);
    } catch (e) {
      console.warn("[DB Agent Association Warning]", e);
    }

    return NextResponse.json(result);
  } catch (error: any) {
    console.error("[API /retell/numbers/associate Error]", error);
    return NextResponse.json(
      { message: "Failed to associate phone number with agent" },
      { status: 500 }
    );
  }
}
