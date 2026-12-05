import { SettingsView } from '@/components/settings/SettingsView';
import { requireAuthIfBackendConfigured } from '@/lib/auth/pageGuard';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  await requireAuthIfBackendConfigured();
  return <SettingsView />;
}
