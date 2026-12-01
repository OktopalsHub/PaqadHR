import type { TenantSettingsData } from 'src/common/interfaces/tenant-settings-data.interface';

export function serializeTenantSettings<T extends { settings: TenantSettingsData }>(payload: T): T {
  if (!payload.settings.billing) {
    return payload;
  }

  const billing = payload.settings.billing;
  return {
    ...payload,
    settings: {
      ...payload.settings,
      billing: {
        ...billing,
        identityBvn: undefined,
        identityNin: undefined,
        hasIdentityBvn: Boolean(billing.identityBvn),
        hasIdentityNin: Boolean(billing.identityNin),
      },
    },
  };
}
