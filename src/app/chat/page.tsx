import { ChatIndexView } from '@/components/chat/ChatIndexView';
import { requireAuthIfBackendConfigured } from '@/lib/auth/pageGuard';

export const dynamic = 'force-dynamic';

export default async function ChatPage() {
  await requireAuthIfBackendConfigured();
  return <ChatIndexView />;
}
