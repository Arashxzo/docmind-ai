import { DocumentLibraryView } from '@/components/documents/DocumentLibraryView';
import { requireAuthIfBackendConfigured } from '@/lib/auth/pageGuard';

export const dynamic = 'force-dynamic';

export default async function DocumentsPage() {
  await requireAuthIfBackendConfigured();
  return <DocumentLibraryView />;
}
