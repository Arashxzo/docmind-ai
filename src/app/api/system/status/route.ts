import { NextResponse } from 'next/server';
import { getBackendReadiness, getOcrLimitsConfig } from '@/lib/config/env';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  const readiness = getBackendReadiness();
  const limits = getOcrLimitsConfig();
  return NextResponse.json(
    {
      ...readiness,
      limits,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  );
}
