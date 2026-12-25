import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';

import { IS_PLATFORM } from '@/shared/utils';
import { useAuth } from '@/modules/auth/context/AuthContext';
import AuthLoadingScreen from '@/modules/auth/AuthLoadingScreen';
import LoginForm from '@/modules/auth/LoginForm';
import SetupForm from '@/modules/auth/SetupForm';
import { useIsMember } from '@/modules/auth/hooks/useIsMember';

// Loaded on demand: every module imports the auth barrel for its hooks, and a
// static import here would pull onboarding's shell and terminal in with them.
const Onboarding = lazy(() => import('@/modules/onboarding').then((module) => ({ default: module.Onboarding })));

type ProtectedRouteProps = {
  children: ReactNode;
};

/** Used by App to gate the routed application behind setup, login and onboarding. */
export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { user, isLoading, needsSetup, hasCompletedOnboarding, refreshOnboardingStatus } = useAuth();
  const isMember = useIsMember();

  if (isLoading) {
    return <AuthLoadingScreen />;
  }

  if (IS_PLATFORM) {
    if (!hasCompletedOnboarding) {
      return (
        <Suspense fallback={<AuthLoadingScreen />}>
          <Onboarding onComplete={refreshOnboardingStatus} />
        </Suspense>
      );
    }

    return <>{children}</>;
  }

  if (needsSetup) {
    return <SetupForm />;
  }

  if (!user) {
    return <LoginForm />;
  }

  // Onboarding sets the machine's git identity and signs providers in through a
  // shell; members may do neither.
  if (!hasCompletedOnboarding && !isMember) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <Onboarding onComplete={refreshOnboardingStatus} />
      </Suspense>
    );
  }

  return <>{children}</>;
}
