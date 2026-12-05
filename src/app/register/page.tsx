import { AuthFormCard } from '@/components/auth/AuthFormCard';
import { redirectIfAuthenticated } from '@/lib/auth/pageGuard';
import { getBackendReadiness } from '@/lib/config/env';

export const dynamic = 'force-dynamic';

export default async function RegisterPage() {
  await redirectIfAuthenticated();
  const readiness = getBackendReadiness();
  return <AuthFormCard mode="register" readiness={readiness} />;
}
