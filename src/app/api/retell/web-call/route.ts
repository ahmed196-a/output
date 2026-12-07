import { requireAuth } from "@/lib/jwt-auth";
import { canAccessAgent } from "@/lib/agent-auth";
import { NextRequest, NextResponse } from 'next/server';
import { createRetellWebCall } from '@/lib/retell-api';
import { createServerSupabaseClient } from '@/lib/supabase-server';
import { findAgentByIdentifier } from '@/lib/validators';

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const body = await req.json();
    const { agentId, retell_agent_id, agent_override } = body;

    let targetAgentId = retell_agent_id || agentId;

    if (!targetAgentId) {
      return NextResponse.json({ message: 'agentId is required' }, { status: 400 });
    }

    if (!(await canAccessAgent(auth.payload, targetAgentId))) {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    try {
      const supabase = createServerSupabaseClient();
      const dbAgent = await findAgentByIdentifier<{ retell_agent_id: string | null }>(
        supabase,
        targetAgentId,
        'retell_agent_id'
      );

      if (dbAgent?.retell_agent_id) {
        targetAgentId = dbAgent.retell_agent_id;
      }
    } catch {
      // Ignore DB lookup fallback and proceed with targetAgentId
    }

    const webCallData = await createRetellWebCall(targetAgentId, agent_override);
    return NextResponse.json(webCallData);
  } catch (error: any) {
    console.error('[API /retell/web-call Error]', error);
    return NextResponse.json(
      { message: error.message || 'Failed to start web call test session on Retell AI' },
      { status: error.status || 500 }
    );
  }
}
