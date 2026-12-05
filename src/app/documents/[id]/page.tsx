import React, { Suspense } from 'react';
import { DocumentViewerView } from '@/components/documents/DocumentViewerView';
import { requireAuthIfBackendConfigured } from '@/lib/auth/pageGuard';

export const dynamic = 'force-dynamic';

export default async function DocumentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAuthIfBackendConfigured();
  const { id } = await params;

  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1440px] px-6 py-8">
          <div className="h-[600px] rounded-xl border border-[var(--dm-border)] bg-[var(--dm-bg-surface)] animate-pulse" />
        </div>
      }
    >
      <DocumentViewerView documentId={id} />
    </Suspense>
  );
}
