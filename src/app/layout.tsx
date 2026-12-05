import type { Metadata } from 'next';
import { DM_Sans, JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import { WorkspaceProvider } from '@/context/WorkspaceContext';
import { AppShell } from '@/components/layout/AppShell';

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-jakarta',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-dm-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-jetbrains',
});

export const metadata: Metadata = {
  title: 'DocMind AI — Document Intelligence Workspace',
  description:
    'AI-powered document intelligence platform for organizing PDF libraries, inspecting source passages, and preparing grounded conversations.',
  openGraph: {
    title: 'DocMind AI — Document Intelligence Workspace',
    description:
      'AI-powered document intelligence platform for organizing PDF libraries, inspecting source passages, and preparing grounded conversations.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'DocMind AI — Document Intelligence Workspace',
    description:
      'AI-powered document intelligence platform for organizing PDF libraries, inspecting source passages, and preparing grounded conversations.',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${plusJakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <WorkspaceProvider>
          <AppShell>{children}</AppShell>
        </WorkspaceProvider>
      </body>
    </html>
  );
}
