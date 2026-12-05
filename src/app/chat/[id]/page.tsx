import { ChatWorkspaceView } from '@/components/chat/ChatWorkspaceView';
import { requireAuthIfBackendConfigured } from '@/lib/auth/pageGuard';

export const dynamic = 'force-dynamic';

export default async function ChatThreadPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAuthIfBackendConfigured();
  const { id } = await params;
  return <ChatWorkspaceView conversationId={id} />;
}
