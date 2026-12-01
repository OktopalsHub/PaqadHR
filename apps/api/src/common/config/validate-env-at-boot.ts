import { Logger } from '@nestjs/common';

import { getBachsSecretKey } from './bachs.config';
import {
  collectAccessExpiresInErrors,
  collectConfigErrors,
  collectCookieErrors,
  collectCriticalErrors,
  collectNombaErrors,
  collectPayrollErrors,
  collectPm2Warnings,
  resolveIntlPayrollProvider,
  resolveIntlRewardsDepositProvider,
  resolveNgPayrollProvider,
  resolveNgRewardsAirtimeProvider,
  resolveNgRewardsDepositProvider,
  resolveRewardsGiftCardProvider,
} from './env-validation-rules';

export function validateEnvAtBoot(): void {
  const logger = new Logger('EnvValidation');
  const isProduction = (process.env.NODE_ENV || 'development') === 'production';
  const errors: string[] = [];
  const warnings: string[] = [];

  const ngPayrollProvider = resolveNgPayrollProvider();
  const ngRewardsDepositProvider = resolveNgRewardsDepositProvider();
  const ngRewardsAirtimeProvider = resolveNgRewardsAirtimeProvider();
  const rewardsGiftCardProvider = resolveRewardsGiftCardProvider();

  errors.push(...collectCriticalErrors());
  errors.push(...collectCookieErrors(isProduction));
  errors.push(...collectConfigErrors());
  errors.push(...collectPayrollErrors());

  const nomba = collectNombaErrors(isProduction);
  errors.push(...nomba.errors);
  warnings.push(...nomba.warnings);

  const pm2 = collectPm2Warnings(isProduction);
  errors.push(...pm2.errors);
  warnings.push(...pm2.warnings);
  errors.push(...collectAccessExpiresInErrors());

  logger.log(
    `NG rails: payroll=${ngPayrollProvider} deposits=${ngRewardsDepositProvider || `(follow payroll:${ngPayrollProvider})`} airtime=${ngRewardsAirtimeProvider}`,
  );
  logger.log(`Rewards gift-card provider: ${rewardsGiftCardProvider}`);

  if (rewardsGiftCardProvider !== 'tremendous') {
    errors.push('REWARDS_GIFT_CARD_PROVIDER must be tremendous');
  }
  if (!process.env.TREMENDOUS_API_KEY?.trim()) {
    warnings.push('TREMENDOUS_API_KEY is empty — gift catalog sync will be skipped');
  }

  if (!process.env.NG_PAYROLL_PROVIDER?.trim() && process.env.NG_PAYMENTS_PROVIDER?.trim()) {
    warnings.push(
      'NG_PAYMENTS_PROVIDER is deprecated — set NG_PAYROLL_PROVIDER (legacy name still works)',
    );
  }
  if (
    !process.env.NG_REWARDS_DEPOSIT_PROVIDER?.trim() &&
    process.env.NG_WALLET_PAYMENTS_PROVIDER?.trim()
  ) {
    warnings.push(
      'NG_WALLET_PAYMENTS_PROVIDER is deprecated — set NG_REWARDS_DEPOSIT_PROVIDER (legacy name still works)',
    );
  }

  const intlPayrollProvider = resolveIntlPayrollProvider();
  const intlRewardsDepositProvider = resolveIntlRewardsDepositProvider();
  if (intlPayrollProvider !== 'bachs') {
    warnings.push('INTL_PAYROLL_PROVIDER must be bachs');
  }
  if (intlRewardsDepositProvider !== 'bachs') {
    warnings.push('INTL_REWARDS_DEPOSIT_PROVIDER must be bachs');
  }
  if (!process.env.BACHS_SECRET_KEY?.trim()) {
    warnings.push(
      'BACHS_SECRET_KEY is not set — international legacy payouts and deposits are unavailable',
    );
  }

  const bachsKey = process.env.BACHS_SECRET_KEY?.trim();
  if (bachsKey && !process.env.BACHS_WEBHOOK_SECRET?.trim()) {
    warnings.push('BACHS_WEBHOOK_SECRET is not set — Bachs webhooks will reject signatures');
  }
  if (
    (process.env.BILLING_NG_PROVIDER === 'bachs' ||
      process.env.BILLING_GLOBAL_PROVIDER === 'bachs') &&
    !bachsKey
  ) {
    warnings.push('BILLING_*_PROVIDER=bachs but BACHS_SECRET_KEY is empty');
  }
  if (ngPayrollProvider === 'bachs' && !isBachsConfigured()) {
    warnings.push('NG_PAYROLL_PROVIDER=bachs but BACHS_SECRET_KEY is empty');
  }
  if (ngRewardsDepositProvider === 'bachs' && !process.env.BACHS_WALLET_TOPUP_PRODUCT_NGN?.trim()) {
    warnings.push(
      'NG_REWARDS_DEPOSIT_PROVIDER=bachs but BACHS_WALLET_TOPUP_PRODUCT_NGN is empty — run sync:bachs-wallet-products',
    );
  }
  if (ngRewardsAirtimeProvider !== 'nomba') {
    warnings.push('NG_REWARDS_AIRTIME_PROVIDER must be nomba');
  }

  for (const warning of warnings) {
    logger.warn(warning);
  }

  if (errors.length > 0) {
    const message = `Environment validation failed:\n${errors.map((e) => `  - ${e}`).join('\n')}`;
    logger.error(message);
    throw new Error(message);
  }

  logger.log('Environment validation passed');
}

function isBachsConfigured(): boolean {
  return Boolean(getBachsSecretKey());
}
