import { NextResponse } from 'next/server';
import { toNextJsHandler } from 'better-auth/next-js';
import { getAuth } from '@/lib/auth/auth';
import { getBackendReadiness } from '@/lib/config/env';
import { assertSameOriginMutation, toSafeApiErrorResponse } from '@/lib/auth/security';
import { enforceRateLimit } from '@/lib/security/rateLimiter';

async function handleAuthRequest(request: Request, method: 'GET' | 'POST'): Promise<Response> {
  if (method === 'POST') {
    const csrfError = assertSameOriginMutation(request);
    if (csrfError) return csrfError;
  }

  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return NextResponse.json(
      {
        error:
          'Authentication backend is not configured. Set DATABASE_URL and BETTER_AUTH_SECRET in .env.local to enable accounts.',
        code: 'BACKEND_NOT_CONFIGURED',
        missingEnvVars: readiness.missingEnvVars,
      },
      { status: 503 },
    );
  }

  try {
    if (method === 'POST') {
      await enforceRateLimit({ request, scope: 'auth' });
    }
    const auth = getAuth();
    const handlers = toNextJsHandler(auth);
    return method === 'GET' ? handlers.GET(request) : handlers.POST(request);
  } catch (err) {
    return toSafeApiErrorResponse(err, 'Authentication request failed.');
  }
}

export async function GET(request: Request): Promise<Response> {
  return handleAuthRequest(request, 'GET');
}

export async function POST(request: Request): Promise<Response> {
  return handleAuthRequest(request, 'POST');
}
