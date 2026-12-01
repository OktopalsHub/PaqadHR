import { BadRequestException } from '@nestjs/common';

import type { BridgeApiService } from '../../../../common/services/bridge-api.service';

/** Bridge's sell rate for a pair. Stablecoins count as USD, and EUR/GBP cross pairs go through USD. */
export async function getBridgeSellRate(
  bridgeApi: Pick<BridgeApiService, 'getExchangeRate'>,
  fromCurrency: string,
  toCurrency: string,
) {
  const from = fromCurrency.toUpperCase();
  const to = toCurrency.toUpperCase();
  const bridgeFrom = from === 'USDC' ? 'USD' : from;
  const bridgeTo = to === 'USDC' ? 'USD' : to;
  if (bridgeFrom === bridgeTo) {
    return {
      sellRate: '1',
      midmarketRate: '1',
      buyRate: '1',
      updatedAt: new Date().toISOString(),
    };
  }
  if (bridgeFrom === 'USD' || bridgeTo === 'USD') {
    const rate = await bridgeApi.getExchangeRate(bridgeFrom, bridgeTo);
    return {
      sellRate: rate.sell_rate,
      midmarketRate: rate.midmarket_rate,
      buyRate: rate.buy_rate,
      updatedAt: rate.updated_at,
    };
  }

  // Bridge publishes USD legs for EUR and GBP rather than every cross pair.
  const [toUsd, fromUsd] = await Promise.all([
    bridgeApi.getExchangeRate(bridgeFrom, 'USD'),
    bridgeApi.getExchangeRate('USD', bridgeTo),
  ]);
  const sellRate = Number(toUsd.sell_rate) * Number(fromUsd.sell_rate);
  if (!Number.isFinite(sellRate) || sellRate <= 0) {
    throw new BadRequestException('Bridge returned an invalid cross-currency exchange rate.');
  }
  return {
    sellRate: sellRate.toPrecision(15),
    midmarketRate: (Number(toUsd.midmarket_rate) * Number(fromUsd.midmarket_rate)).toPrecision(15),
    buyRate: (Number(toUsd.buy_rate) * Number(fromUsd.buy_rate)).toPrecision(15),
    updatedAt:
      Date.parse(toUsd.updated_at) < Date.parse(fromUsd.updated_at)
        ? toUsd.updated_at
        : fromUsd.updated_at,
  };
}
