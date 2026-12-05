'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FileText, Home, MessageSquare, Settings } from 'lucide-react';

export function MobileBottomNav() {
  const pathname = usePathname();

  // Hide on active chat threads so fixed message composer sits cleanly above keyboard
  const isActiveChatThread = pathname.startsWith('/chat/');
  if (isActiveChatThread) return null;

  const tabs = [
    { href: '/', label: 'Home', icon: Home },
    { href: '/documents', label: 'Library', icon: FileText },
    { href: '/chat', label: 'Chat', icon: MessageSquare },
    { href: '/settings', label: 'Settings', icon: Settings },
  ];

  const isActive = (href: string) => {
    if (href === '/') return pathname === '/';
    return pathname.startsWith(href);
  };

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 min-h-14 pb-[env(safe-area-inset-bottom)] bg-[var(--dm-bg-surface)] border-t border-[var(--dm-border)] grid grid-cols-4 items-center px-1"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = isActive(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-md transition-colors ${
              active
                ? 'text-zinc-950 dark:text-zinc-50 font-semibold'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            <Icon
              className={`h-[18px] w-[18px] shrink-0 ${
                active ? 'text-amber-700 dark:text-amber-400' : ''
              }`}
              aria-hidden="true"
            />
            <span className="text-[11px] leading-none tracking-tight">{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
