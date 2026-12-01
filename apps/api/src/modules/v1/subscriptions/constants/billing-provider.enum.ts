export enum BillingProvider {
  NOMBA = 'nomba',
  BACHS = 'bachs',
}

export function isManagedSubscriptionProvider(provider: BillingProvider): boolean {
  return provider === BillingProvider.BACHS;
}
