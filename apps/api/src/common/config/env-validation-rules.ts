import { getBridgePayrollCapabilities } from './bridge-payroll-capabilities.config';
import { parseDurationToMs } from './parse-duration.util';
import { resolveTrustedOrigins } from './trusted-origins';

export const CRITICAL = [
  'DATABASE_URL',
  'ACCESS_SECRET',
  'REFRESH_SECRET',
  'ENCRYPTION_KEY',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET_NAME',
] as const;

export function resolveNgPayrollProvider(): string {
  return (process.env.NG_PAYROLL_PROVIDER || process.env.NG_PAYMENTS_PROVIDER || 'nomba')
    .trim()
    .toLowerCase();
}

export function resolveNgRewardsDepositProvider(): string {
  return (process.env.NG_REWARDS_DEPOSIT_PROVIDER || process.env.NG_WALLET_PAYMENTS_PROVIDER || '')
    .trim()
    .toLowerCase();
}

export function resolveIntlPayrollProvider(): string {
  return (process.env.INTL_PAYROLL_PROVIDER || 'bachs').trim().toLowerCase();
}

export function resolveIntlRewardsDepositProvider(): string {
  return (process.env.INTL_REWARDS_DEPOSIT_PROVIDER || 'bachs').trim().toLowerCase();
}

export function resolveNgRewardsAirtimeProvider(): string {
  return (process.env.NG_REWARDS_AIRTIME_PROVIDER || 'nomba').trim().toLowerCase();
}

export function resolveRewardsGiftCardProvider(): string {
  const value = (process.env.REWARDS_GIFT_CARD_PROVIDER || 'tremendous').trim().toLowerCase();
  return value || 'tremendous';
}

export interface EnvValidationResult {
  errors: string[];
  warnings: string[];
}

export function collectCriticalErrors(): string[] {
  const errors: string[] = [];
  for (const key of CRITICAL) {
    if (!process.env[key]?.trim()) {
      errors.push(`${key} is not set`);
    }
  }
  return errors;
}

export function collectCookieErrors(isProduction: boolean): string[] {
  const errors: string[] = [];
  const cookieCrossSite = process.env.COOKIE_CROSS_SITE?.trim().toLowerCase();
  if (cookieCrossSite !== undefined && !['true', 'false'].includes(cookieCrossSite)) {
    errors.push('COOKIE_CROSS_SITE must be true or false');
  }
  if (isProduction && cookieCrossSite !== 'true') {
    errors.push('COOKIE_CROSS_SITE=true is required in production');
  }
  if (cookieCrossSite === 'true') {
    const appDomain = process.env.APP_DOMAIN?.trim();
    if (!appDomain || appDomain === 'localhost') {
      errors.push('COOKIE_CROSS_SITE=true requires a non-localhost APP_DOMAIN');
    }
  }
  return errors;
}

export function collectPayrollErrors(): string[] {
  const errors: string[] = [];
  if (process.env.BRIDGE_PAYROLL_CAPABILITIES?.trim()) {
    try {
      getBridgePayrollCapabilities();
    } catch {
      errors.push('BRIDGE_PAYROLL_CAPABILITIES is not a valid capability list');
    }
  }
  const nombaPayroll = process.env.NOMBA_PAYROLL_NGN_ENABLED?.trim().toLowerCase();
  if (
    nombaPayroll !== undefined &&
    nombaPayroll !== '' &&
    !['true', 'false'].includes(nombaPayroll)
  ) {
    errors.push('NOMBA_PAYROLL_NGN_ENABLED must be true or false');
  }
  if (nombaPayroll === 'true') {
    const fee = Number(process.env.PAYROLL_PAYOUT_FEE_NOMBA_NGN);
    if (!process.env.PAYROLL_PAYOUT_FEE_NOMBA_NGN?.trim() || !Number.isFinite(fee) || fee <= 0) {
      errors.push('NOMBA_PAYROLL_NGN_ENABLED=true requires PAYROLL_PAYOUT_FEE_NOMBA_NGN > 0');
    }
  }
  return errors;
}

export function collectConfigErrors(): string[] {
  const errors: string[] = [];
  if (resolveTrustedOrigins().length === 0) {
    errors.push('TRUSTED_ORIGINS is not set');
  }
  if (process.env.NODE_ENV === 'production') {
    const hops = Number.parseInt(process.env.TRUST_PROXY ?? '', 10);
    if (!Number.isInteger(hops) || hops < 1) {
      errors.push(
        'TRUST_PROXY must be the number of reverse-proxy hops (>= 1) in production; otherwise every client shares the proxy IP for rate limits and lockout',
      );
    }
  }
  const publicId = process.env.R2_PUBLIC_ID?.trim();
  const customDomain = process.env.R2_CUSTOM_DOMAIN?.trim();
  if (!publicId && !customDomain) {
    errors.push('Set R2_PUBLIC_ID or R2_CUSTOM_DOMAIN for public file URLs');
  }
  const encryptionKey = process.env.ENCRYPTION_KEY?.trim();
  if (encryptionKey && encryptionKey.length < 32) {
    errors.push('ENCRYPTION_KEY must be at least 32 characters');
  }
  return errors;
}

export function collectNombaErrors(isProduction: boolean): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const nombaLive = process.env.NOMBA_LIVE === 'true';

  if (nombaLive && !isProduction) {
    warnings.push(
      'NOMBA_LIVE=true while NODE_ENV is not production — real Nomba charges may run outside production app mode',
    );
  }
  if (nombaLive && !process.env.NOMBA_WEBHOOK_SIGNATURE_KEY?.trim()) {
    errors.push('NOMBA_WEBHOOK_SIGNATURE_KEY is required when NOMBA_LIVE=true');
  }
  if (isProduction) {
    const nombaOk =
      process.env.NOMBA_CLIENT_ID?.trim() &&
      process.env.NOMBA_CLIENT_SECRET?.trim() &&
      (process.env.NOMBA_PARENT_ACCOUNT_ID?.trim() || process.env.NOMBA_ACCOUNT_ID?.trim());
    if (!nombaOk) {
      warnings.push(
        'Nomba billing is not fully configured (NOMBA_CLIENT_ID/SECRET/PARENT_ACCOUNT_ID)',
      );
    }
    if (!nombaLive && !process.env.NOMBA_WEBHOOK_SIGNATURE_KEY?.trim()) {
      warnings.push(
        'NOMBA_WEBHOOK_SIGNATURE_KEY is not set — Nomba webhooks will reject signatures',
      );
    }
    const nombaBase = process.env.NOMBA_BASE_URL?.trim().replace(/\/$/, '');
    if (nombaLive && nombaBase?.includes('sandbox.nomba.com')) {
      warnings.push(
        'NOMBA_LIVE=true but NOMBA_BASE_URL points at sandbox — credentials/host mismatch risk',
      );
    }
    if (!nombaLive && nombaBase === 'https://api.nomba.com') {
      warnings.push(
        'NOMBA_LIVE is not true but NOMBA_BASE_URL is production — pair sandbox credentials with sandbox.nomba.com',
      );
    }
  }
  return { errors, warnings };
}

export function collectAccessExpiresInErrors(): string[] {
  const errors: string[] = [];
  const accessExpiresIn = process.env.ACCESS_EXPIRES_IN?.trim() || '15m';
  const parsedMs = parseDurationToMs(accessExpiresIn);
  if (parsedMs === null) {
    errors.push(`ACCESS_EXPIRES_IN has invalid format (got ${accessExpiresIn})`);
  } else if (parsedMs > 15 * 60 * 1000) {
    errors.push(
      `ACCESS_EXPIRES_IN must be <=15m per SECURITY.md high-security mandate (got ${accessExpiresIn})`,
    );
  }
  return errors;
}

export function collectPm2Warnings(isProduction: boolean): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pm2Instances = Number(process.env.instances ?? process.env.PM2_INSTANCES ?? 1);
  if (isProduction && pm2Instances > 1) {
    errors.push(
      `PM2 is running ${pm2Instances} workers — in-memory rate limits are per-process and security thresholds multiply. Use pm2 -i 1 (see apps/api/Dockerfile).`,
    );
  }
  if (isProduction) {
    warnings.push(
      'Using in-memory rate limits — requires single PM2 worker (-i 1) and single container; not safe for horizontal scale',
    );
  }
  return { errors, warnings };
}
