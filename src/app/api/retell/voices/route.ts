import { requireAuth } from "@/lib/jwt-auth";
import { NextRequest, NextResponse } from 'next/server';
import { listRetellVoices } from '@/lib/retell-api';

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const voices = await listRetellVoices();
    return NextResponse.json(voices);
  } catch (error: any) {
    console.error('[API /retell/voices Error]', error);
    return NextResponse.json(
      { message: error.message || 'Failed to fetch voices' },
      { status: 500 }
    );
  }
}
