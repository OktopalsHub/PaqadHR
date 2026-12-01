import type { RateLimitRule } from './rate-limit-rule.interface';

export interface RateLimitConfig {
  rules: RateLimitRule[];
  /**
   * When the shared Postgres store is unreachable, deny instead of falling back to this
   * process's memory. Use for brute-force and abuse-sensitive routes, where a per-instance
   * counter would multiply the limit by the number of replicas.
   */
  failClosed?: boolean;
}
