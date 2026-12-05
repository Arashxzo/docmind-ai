'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowRight, Loader2, Lock, Mail, User } from 'lucide-react';
import { authClient } from '@/lib/auth/client';
import { useWorkspace } from '@/context/WorkspaceContext';
import { DocMindLogo } from '@/components/layout/DocMindLogo';
import {
  buttonClasses,
  INPUT_CONTROL_CLASS,
  SURFACE_CARD_CLASS,
} from '@/components/ui/primitives';
import type { BackendReadiness } from '@/lib/config/env';

interface AuthFormCardProps {
  mode: 'login' | 'register';
  readiness: BackendReadiness;
}

export function AuthFormCard({ mode, readiness }: AuthFormCardProps) {
  const router = useRouter();
  const { refreshWorkspace } = useWorkspace();
  const isRegister = mode === 'register';

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const authReady = readiness.databaseConfigured && readiness.authConfigured;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!authReady) {
      setError(
        `Authentication is unavailable until backend environment variables are configured (${readiness.missingEnvVars.join(', ')}).`,
      );
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    if (isRegister && name.trim().length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }

    setIsSubmitting(true);
    try {
      if (isRegister) {
        const res = await authClient.signUp.email({
          name: name.trim(),
          email: trimmedEmail,
          password,
        });
        if (res.error) {
          setError(res.error.message || 'Unable to create account. Please verify your details.');
          return;
        }
      } else {
        const res = await authClient.signIn.email({
          email: trimmedEmail,
          password,
        });
        if (res.error) {
          setError(res.error.message || 'Invalid email or password.');
          return;
        }
      }

      await refreshWorkspace();
      router.replace('/');
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to complete authentication request.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-4 py-10 bg-[var(--dm-bg-canvas)] text-[var(--dm-text-primary)]">
      <div className="w-full max-w-[400px] space-y-6">
        <div className="flex flex-col items-center text-center space-y-2">
          <DocMindLogo />
          <h1 className="font-display text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 pt-2">
            {isRegister ? 'Create your workspace account' : 'Sign in to DocMind AI'}
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed max-w-xs">
            {isRegister
              ? 'Each account isolates your PDF library, extracted pages, and research threads.'
              : 'Access your private PDF library, extracted text, and research history.'}
          </p>
        </div>

        {!authReady && (
          <div
            role="status"
            className="rounded-lg border border-amber-700/25 bg-amber-500/10 p-3.5 space-y-2 text-xs text-amber-900 dark:text-amber-200"
          >
            <div className="font-medium">Backend database not configured in this environment</div>
            <p className="leading-relaxed opacity-90">
              Missing configuration:{' '}
              <span className="font-mono-tabular">{readiness.missingEnvVars.join(', ')}</span>.
              Run <span className="font-mono-tabular">docker compose up -d</span> and configure{' '}
              <span className="font-mono-tabular">.env.local</span> to enable PostgreSQL accounts.
            </p>
            <Link
              href="/"
              className="inline-flex items-center gap-1 font-medium underline underline-offset-2 pt-0.5"
            >
              <span>Continue in local browser workspace</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        )}

        <form onSubmit={handleSubmit} className={`${SURFACE_CARD_CLASS} p-5 sm:p-6 space-y-4`}>
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-600/25 bg-red-500/10 px-3 py-2.5 text-xs text-red-800 dark:text-red-200"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {isRegister && (
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Full Name
              </span>
              <div className="relative">
                <User
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  autoComplete="name"
                  required
                  disabled={!authReady || isSubmitting}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Elena Vance"
                  className={`${INPUT_CONTROL_CLASS} pl-9`}
                />
              </div>
            </label>
          )}

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Email Address
            </span>
            <div className="relative">
              <Mail
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400"
                aria-hidden="true"
              />
              <input
                type="email"
                autoComplete="email"
                required
                disabled={!authReady || isSubmitting}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className={`${INPUT_CONTROL_CLASS} pl-9`}
              />
            </div>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Password
            </span>
            <div className="relative">
              <Lock
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400"
                aria-hidden="true"
              />
              <input
                type="password"
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                required
                minLength={8}
                disabled={!authReady || isSubmitting}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 8 characters"
                className={`${INPUT_CONTROL_CLASS} pl-9`}
              />
            </div>
          </label>

          <button
            type="submit"
            disabled={!authReady || isSubmitting}
            className={buttonClasses('primary', 'md', 'w-full')}
          >
            {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>{isRegister ? 'Create Account' : 'Sign In'}</span>
          </button>
        </form>

        <p className="text-center text-xs text-zinc-500 dark:text-zinc-400">
          {isRegister ? (
            <>
              Already have an account?{' '}
              <Link
                href="/login"
                className="font-medium text-zinc-900 dark:text-zinc-100 underline underline-offset-2"
              >
                Sign in
              </Link>
            </>
          ) : (
            <>
              Need an account?{' '}
              <Link
                href="/register"
                className="font-medium text-zinc-900 dark:text-zinc-100 underline underline-offset-2"
              >
                Create account
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
