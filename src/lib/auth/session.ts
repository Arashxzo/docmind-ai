import { headers } from 'next/headers';
import { eq } from 'drizzle-orm';
import { getBackendReadiness } from '@/lib/config/env';
import { getDb } from '@/lib/db';
import { workspaces, workspaceSettings } from '@/lib/db/schema';
import { getAuth } from './auth';
import { UnauthorizedError } from './security';

export interface AuthenticatedSession {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    image?: string | null;
  };
  session: {
    id: string;
    userId: string;
    expiresAt: Date;
  };
}

export async function getServerSession(): Promise<AuthenticatedSession | null> {
  const readiness = getBackendReadiness();
  if (!readiness.databaseConfigured || !readiness.authConfigured) {
    return null;
  }

  const auth = getAuth();
  const reqHeaders = await headers();
  const result = await auth.api.getSession({ headers: reqHeaders });

  if (!result || !result.user || !result.session) {
    return null;
  }

  return {
    user: {
      id: result.user.id,
      name: result.user.name,
      email: result.user.email,
      emailVerified: Boolean(result.user.emailVerified),
      image: result.user.image ?? null,
    },
    session: {
      id: result.session.id,
      userId: result.session.userId,
      expiresAt: new Date(result.session.expiresAt),
    },
  };
}

export async function requireServerSession(): Promise<AuthenticatedSession> {
  const session = await getServerSession();
  if (!session) {
    throw new UnauthorizedError();
  }
  return session;
}

export async function ensureUserWorkspace(params: {
  userId: string;
  userName?: string;
  avatarUrl?: string | null;
}): Promise<{ id: string; name: string; slug: string }> {
  const db = getDb();
  const existing = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
    })
    .from(workspaces)
    .where(eq(workspaces.ownerUserId, params.userId))
    .limit(1);

  if (existing.length > 0) {
    return existing[0];
  }

  const workspaceId = `ws_${params.userId}`;
  const firstName = params.userName?.trim().split(/\s+/)[0] || 'Personal';
  const name = `${firstName} Workspace`;
  const now = new Date();

  await db
    .insert(workspaces)
    .values({
      id: workspaceId,
      ownerUserId: params.userId,
      name,
      slug: 'personal',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  await db
    .insert(workspaceSettings)
    .values({
      id: `set_${params.userId}`,
      userId: params.userId,
      workspaceId,
      role: 'Workspace Owner',
      organization: 'Personal Workspace',
      avatarUrl: params.avatarUrl || '/images/avatar_workspace_user.jpg',
      updatedAt: now,
    })
    .onConflictDoNothing();

  return { id: workspaceId, name, slug: 'personal' };
}
