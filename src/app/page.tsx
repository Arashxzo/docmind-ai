import { DashboardView } from '@/components/dashboard/DashboardView';
import { requireAuthIfBackendConfigured } from '@/lib/auth/pageGuard';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  await requireAuthIfBackendConfigured();
  return <DashboardView />;
}
