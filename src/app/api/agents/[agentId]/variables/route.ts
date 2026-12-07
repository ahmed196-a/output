import { findAgentByIdentifier } from "@/lib/validators";
import { requireAuth } from "@/lib/jwt-auth";
import { canAccessAgent } from "@/lib/agent-auth";
import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase-server";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ agentId: string }> }
) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;
  const { agentId: _authAgentId } = await context.params;
  if (!(await canAccessAgent(auth.payload, _authAgentId))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const { agentId } = await context.params;
    const body = await req.json();
    const { variables = {} } = body;

    const supabase = createServerSupabaseClient();

    const dbAgent = await findAgentByIdentifier(supabase, agentId, "*");

    if (dbAgent) {
      const config = dbAgent.config || {};
      config.variables = variables;

      await supabase
        .from("agents")
        .update({
          config,
          updated_at: new Date().toISOString(),
        })
        .eq("id", dbAgent.id);
    }

    return NextResponse.json({
      success: true,
      section: "variables",
      data: { variables },
    });
  } catch (error: any) {
    console.error("[PATCH /api/agents/[agentId]/variables]", error);
    return NextResponse.json(
      { error: error.message || "Failed to update dynamic variables" },
      { status: 500 }
    );
  }
}
