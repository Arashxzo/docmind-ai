import { NextResponse } from 'next/server';
import { getBackendReadiness } from '@/lib/config/env';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  const readiness = getBackendReadiness();
  return NextResponse.json(readiness, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
}
