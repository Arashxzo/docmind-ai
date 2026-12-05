'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Menu, Upload } from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { buttonClasses } from '@/components/ui/primitives';
import { Sidebar } from './Sidebar';
import { MobileBottomNav } from './MobileBottomNav';
import { UploadDocumentModal } from '@/components/documents/UploadDocumentModal';

function resolveSectionTitle(pathname: string): string {
  if (pathname === '/') return 'Overview';
  if (pathname === '/documents') return 'Documents';
  if (pathname.startsWith('/documents/')) return 'Reader';
  if (pathname === '/chat' || pathname.startsWith('/chat/')) return 'Research Chat';
  if (pathname === '/settings') return 'Settings';
  return 'Workspace';
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { openUploadModal, backendMode, authStatus, isHydrated } = useWorkspace();

  const isAuthPage = pathname === '/login' || pathname === '/register';

  useEffect(() => {
    if (!isAuthPage && isHydrated && backendMode && authStatus === 'unauthenticated') {
      router.replace('/login');
    }
  }, [isAuthPage, isHydrated, backendMode, authStatus, router]);

  const handleCloseMobile = useCallback(() => {
    setMobileOpen(false);
  }, []);

  if (isAuthPage) {
    return <>{children}</>;
  }

  if (backendMode && authStatus === 'unauthenticated') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--dm-bg-canvas)] text-xs text-zinc-500 dark:text-zinc-400">
        Redirecting to sign in...
      </div>
    );
  }

  const sectionTitle = resolveSectionTitle(pathname);
  const hasBottomNav = !pathname.startsWith('/chat/');

  return (
    <div className="min-h-screen flex bg-[var(--dm-bg-canvas)] text-[var(--dm-text-primary)]">
      <Sidebar mobileOpen={mobileOpen} onCloseMobile={handleCloseMobile} />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact sticky top header */}
        <header className="sticky top-0 z-30 h-13 flex items-center justify-between gap-3 px-3 sm:px-6 lg:px-8 bg-[var(--dm-bg-canvas)] border-b border-[var(--dm-border)]">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileOpen}
              aria-controls="mobile-nav-drawer"
              className="lg:hidden inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-zinc-700 dark:text-zinc-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>

            <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm min-w-0">
              <Link
                href="/"
                className="hidden sm:inline text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors whitespace-nowrap"
              >
                DocMind
              </Link>
              <span aria-hidden="true" className="hidden sm:inline text-zinc-400 dark:text-zinc-600">
                /
              </span>
              <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                {sectionTitle}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openUploadModal}
              className={buttonClasses('primary', 'sm')}
            >
              <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Upload PDF</span>
            </button>
          </div>
        </header>

        <main className={`flex-1 min-w-0 ${hasBottomNav ? 'pb-16 md:pb-0' : ''}`}>
          {children}
        </main>
      </div>

      <MobileBottomNav />
      <UploadDocumentModal />
    </div>
  );
}

