'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

import { captureAttribution } from '@/lib/observability/attribution';
import { resetCorrelationId } from '@/lib/observability/correlation-id';

/** Records first-party campaign attribution and rotates the request correlation id per route. */
export function ObservabilityProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  useEffect(() => {
    captureAttribution();
  }, []);

  useEffect(() => {
    resetCorrelationId();
  }, [pathname]);

  return children;
}
