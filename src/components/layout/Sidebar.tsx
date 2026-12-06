'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  FileText,
  Home,
  LogOut,
  MessageSquare,
  Plus,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { useWorkspace } from '@/context/WorkspaceContext';
import { formatShortDate } from '@/lib/format';
import { getUserInitials } from '@/lib/profile';
import { buttonClasses } from '@/components/ui/primitives';
import { DocMindLogo } from './DocMindLogo';

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({ mobileOpen, onCloseMobile }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [deletingConversation, setDeletingConversation] = React.useState(false);
  const [deleteConversationError, setDeleteConversationError] = React.useState<string | null>(null);
  const {
    conversations,
    settings,
    backendMode,
    authStatus,
    profileLoadStatus,
    currentUser,
    signOut,
    createConversation,
    deleteConversation,
  } = useWorkspace();

  useEffect(() => {
    onCloseMobile();
  }, [pathname, onCloseMobile]);

  useEffect(() => {
    if (!mobileOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileOpen, onCloseMobile]);

  const handleNewChat = () => {
    const conv = createConversation();
    onCloseMobile();
    router.push(`/chat/${conv.id}`);
  };

  const navItems = [
    { href: '/', label: 'Overview', icon: Home },
    { href: '/documents', label: 'Documents', icon: FileText },
    { href: '/chat', label: 'Conversations', icon: MessageSquare },
    { href: '/settings', label: 'Settings', icon: Settings },
  ];

  const isNavActive = (href: string) => {
    if (href === '/') return pathname === '/';
    if (href === '/chat') return pathname === '/chat';
    return pathname.startsWith(href);
  };

  const displayName = currentUser?.name || settings.profile.fullName;
  const displaySub = currentUser?.email || settings.profile.role;
  const isProfileLoading = profileLoadStatus === 'loading';

  const initials = getUserInitials(displayName);

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[var(--dm-bg-sidebar)] border-r border-[var(--dm-border)] select-none">
      {/* Brand header */}
      <div className="flex h-13 items-center justify-between px-4 border-b border-[var(--dm-border)] shrink-0">
        <Link
          href="/"
          onClick={onCloseMobile}
          className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500 rounded-md"
        >
          <DocMindLogo />
        </Link>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Primary New Chat button */}
      <div className="px-3 pt-3.5 pb-2 shrink-0">
        <button
          type="button"
          onClick={handleNewChat}
          className={buttonClasses('primary', 'md', 'w-full')}
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>New Chat</span>
        </button>
      </div>

      {/* Primary navigation */}
      <nav aria-label="Workspace navigation" className="px-2.5 py-1.5 space-y-0.5 shrink-0">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = isNavActive(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onCloseMobile}
              aria-current={active ? 'page' : undefined}
              className={`min-h-[44px] lg:min-h-[34px] flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm lg:text-[13px] font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[var(--dm-bg-surface)] text-zinc-950 dark:text-zinc-50 border border-[var(--dm-border)] shadow-2xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.04] border border-transparent'
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  active ? 'text-amber-700 dark:text-amber-400' : 'opacity-75'
                }`}
                aria-hidden="true"
              />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      {/* Recent Conversations */}
      <div className="mt-3 flex-1 min-h-0 flex flex-col border-t border-[var(--dm-border)] pt-3">
        <div className="flex items-center justify-between px-4 pb-1.5">
          <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Recent Threads
          </span>
          <Link
            href="/chat"
            onClick={onCloseMobile}
            className="min-h-[44px] lg:min-h-0 inline-flex items-center text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            All
          </Link>
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-0.5">
          {deleteConversationError && (
            <p role="alert" className="px-2 py-2 text-xs text-red-700 dark:text-red-300">
              {deleteConversationError}
            </p>
          )}
          {conversations.length === 0 ? (
            <p className="px-2 py-3 text-xs text-zinc-500 dark:text-zinc-500 leading-relaxed">
              No threads yet. Start a chat to scope questions against your PDFs.
            </p>
          ) : (
            conversations.slice(0, 12).map((conv) => {
              const convHref = `/chat/${conv.id}`;
              const active = pathname === convHref;
              return (
                <div
                  key={conv.id}
                  className={`group flex items-center gap-1 rounded-md transition-colors ${
                    active
                      ? 'bg-[var(--dm-bg-surface)] border border-[var(--dm-border)] text-zinc-950 dark:text-zinc-50'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-black/[0.04] dark:hover:bg-white/[0.04] hover:text-zinc-950 dark:hover:text-zinc-200 border border-transparent'
                  }`}
                >
                  <Link
                    href={convHref}
                    onClick={onCloseMobile}
                    className="flex-1 min-w-0 min-h-[44px] lg:min-h-[36px] flex items-center gap-2 px-2 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500 rounded-md"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium">{conv.title}</div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-500 truncate">
                        {formatShortDate(conv.updatedAt)}
                      </div>
                    </div>
                  </Link>
                  <button
                    type="button"
                    disabled={deletingConversation}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setDeletingConversation(true);
                      setDeleteConversationError(null);
                      try {
                        await deleteConversation(conv.id);
                        if (pathname === convHref) {
                          router.push('/chat');
                        }
                      } catch (error) {
                        setDeleteConversationError(
                          error instanceof Error
                            ? error.message
                            : 'Failed to delete conversation. Please retry.',
                        );
                      } finally {
                        setDeletingConversation(false);
                      }
                    }}
                    aria-label={`Delete conversation ${conv.title}`}
                    className="opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100 disabled:opacity-50 mr-1 inline-flex min-h-[44px] min-w-[44px] lg:min-h-[32px] lg:min-w-[32px] items-center justify-center rounded text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-500/10 transition-opacity shrink-0 cursor-pointer disabled:cursor-wait"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* User profile section */}
      <div className="border-t border-[var(--dm-border)] p-2.5 shrink-0 flex items-center gap-1">
        <Link
          href="/settings"
          onClick={onCloseMobile}
          aria-busy={isProfileLoading}
          className="flex-1 min-w-0 flex items-center gap-2.5 rounded-md p-2 min-h-[44px] hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500"
        >
          {isProfileLoading ? (
            <div
              role="status"
              aria-label="Loading profile"
              className="flex min-w-0 flex-1 items-center gap-2.5 animate-pulse"
            >
              <div className="h-8 w-8 shrink-0 rounded-md bg-zinc-200 dark:bg-zinc-700" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="h-3 w-24 rounded bg-zinc-200 dark:bg-zinc-700" />
                <div className="h-2.5 w-16 rounded bg-zinc-100 dark:bg-zinc-800" />
              </div>
            </div>
          ) : (
            <>
              <div className="relative h-8 w-8 rounded-md overflow-hidden bg-zinc-200 dark:bg-zinc-800 border border-[var(--dm-border)] shrink-0 flex items-center justify-center text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                {settings.profile.avatarUrl ? (
                  <img
                    src={settings.profile.avatarUrl}
                    alt={displayName}
                    width={30}
                    height={30}
                    referrerPolicy="no-referrer"
                    style={{ width: 30, height: 30 }}
                    className="block shrink-0 object-cover"
                  />
                ) : (
                  <span>{initials}</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {displayName}
                </div>
                <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  {displaySub}
                </div>
              </div>
            </>
          )}
        </Link>
        {backendMode && authStatus === 'authenticated' ? (
          <button
            type="button"
            onClick={async () => {
              await signOut();
              onCloseMobile();
              router.replace('/login');
            }}
            aria-label="Sign out"
            title="Sign out"
            className="inline-flex min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] items-center justify-center rounded-md text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : (
          <div
            aria-hidden="true"
            className="h-11 w-11 shrink-0 lg:h-9 lg:w-9"
          />
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop compact sidebar */}
      <aside className="hidden lg:block w-[240px] shrink-0 h-screen sticky top-0">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          id="mobile-nav-drawer"
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
        >
          <div
            className="fixed inset-0 bg-black/45"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[280px] max-w-[85vw] h-full shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
