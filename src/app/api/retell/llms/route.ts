import { requireAuth, requireAdmin } from "@/lib/jwt-auth";
import { NextRequest, NextResponse } from "next/server";
import { listRetellLlms, createRetellLlm, getRetellAgent } from "@/lib/retell-api";
import { getOwnedAgentIds } from "@/lib/tenant-ownership";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const ownedAgentIds = await getOwnedAgentIds(auth.payload);

    // Admins can list all LLMs
    if (ownedAgentIds === null) {
      const llms = await listRetellLlms();
      return NextResponse.json(llms);
    }

    // Non-admins only see LLMs attached to their own agents
    if (ownedAgentIds.size === 0) {
      return NextResponse.json([]);
    }

    const allowedLlmIds = new Set<string>();
    await Promise.all(
      Array.from(ownedAgentIds).map(async (aid) => {
        if (!aid.startsWith("agent_")) return;
        try {
          const agent = await getRetellAgent(aid);
          const llmId = agent?.response_engine?.llm_id;
          if (llmId) allowedLlmIds.add(llmId);
        } catch {
          // ignore unresolvable local UUIDs
        }
      })
    );

    if (allowedLlmIds.size === 0) {
      return NextResponse.json([]);
    }

    const allLlms = await listRetellLlms();
    const scoped = Array.isArray(allLlms)
      ? allLlms.filter((l: any) => l?.llm_id && allowedLlmIds.has(l.llm_id))
      : [];
    return NextResponse.json(scoped);
  } catch (error: any) {
    console.error("[API /retell/llms GET Error]", error);
    return NextResponse.json(
      { message: "Failed to fetch LLMs" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, ["super_admin", "admin", "operations"]);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const { model, general_prompt, begin_message } = body;

    const createdLlm = await createRetellLlm({
      model: model || "gpt-4o",
      general_prompt,
      begin_message,
    });

    return NextResponse.json(createdLlm);
  } catch (error: any) {
    console.error("[API /retell/llms POST Error]", error);
    return NextResponse.json(
      { message: "Failed to create LLM" },
      { status: 500 }
    );
  }
}
