import { redirect } from 'next/navigation';
import { getBackendReadiness } from '@/lib/config/env';
import { getServerSession, type AuthenticatedSession } from './session';

export async function requireAuthIfBackendConfigured(): Promise<AuthenticatedSession | null> {
  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return null;
  }

  const session = await getServerSession();
  if (!session) {
    redirect('/login');
  }
  return session;
}

export async function redirectIfAuthenticated(): Promise<void> {
  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return;
  }

  const session = await getServerSession();
  if (session) {
    redirect('/');
  }
}
