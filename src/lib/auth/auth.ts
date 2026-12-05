import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { nextCookies } from 'better-auth/next-js';
import { eq } from 'drizzle-orm';
import { getAuthConfig } from '@/lib/config/env';
import { getDb } from '@/lib/db';
import * as schema from '@/lib/db/schema';

export type DocMindAuth = ReturnType<typeof createAuthInstance>;

function createAuthInstance() {
  const db = getDb();
  const authConfig = getAuthConfig();

  return betterAuth({
    appName: 'DocMind AI',
    baseURL: authConfig.baseUrl,
    secret: authConfig.secret,
    trustedOrigins: authConfig.trustedOrigins,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema,
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    advanced: {
      useSecureCookies: authConfig.isHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: authConfig.isHttps ? 'none' : 'lax',
        secure: authConfig.isHttps,
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (createdUser) => {
            const existingWorkspace = await db
              .select({ id: schema.workspaces.id })
              .from(schema.workspaces)
              .where(eq(schema.workspaces.ownerUserId, createdUser.id))
              .limit(1);

            if (existingWorkspace.length > 0) return;

            const workspaceId = `ws_${createdUser.id}`;
            const now = new Date();

            await db
              .insert(schema.workspaces)
              .values({
                id: workspaceId,
                ownerUserId: createdUser.id,
                name: `${createdUser.name.split(' ')[0] || 'Personal'} Workspace`,
                slug: 'personal',
                createdAt: now,
                updatedAt: now,
              })
              .onConflictDoNothing();

            await db
              .insert(schema.workspaceSettings)
              .values({
                id: `set_${createdUser.id}`,
                userId: createdUser.id,
                workspaceId,
                role: 'Workspace Owner',
                organization: 'Personal Workspace',
                avatarUrl: createdUser.image || '/images/avatar_workspace_user.jpg',
                updatedAt: now,
              })
              .onConflictDoNothing();
          },
        },
      },
    },
    plugins: [nextCookies()],
  });
}

const globalForAuth = globalThis as unknown as {
  __docmindAuthInstance?: DocMindAuth;
  __docmindAuthCacheKey?: string;
};

export function getAuth(): DocMindAuth {
  const { baseUrl, secret } = getAuthConfig();
  const dbUrl = process.env.DATABASE_URL ?? '';
  const cacheKey = `${baseUrl}::${secret.length}::${dbUrl}`;

  if (globalForAuth.__docmindAuthInstance && globalForAuth.__docmindAuthCacheKey === cacheKey) {
    return globalForAuth.__docmindAuthInstance;
  }

  const instance = createAuthInstance();
  globalForAuth.__docmindAuthInstance = instance;
  globalForAuth.__docmindAuthCacheKey = cacheKey;
  return instance;
}
