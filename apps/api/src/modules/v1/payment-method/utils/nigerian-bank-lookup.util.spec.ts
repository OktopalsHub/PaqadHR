import { mergeBankLogos, nombaBankCodesToTry } from './nigerian-bank-lookup.util';

describe('nigerian-bank-lookup.util', () => {
  it('tries only the bank code it was given against Nomba', () => {
    expect(nombaBankCodesToTry(' 100004 ')).toEqual(['100004']);
    expect(nombaBankCodesToTry('100033')).toEqual(['100033']);
  });

  it('merges Nomba logos onto the primary bank rows by code and name', () => {
    const merged = mergeBankLogos(
      [
        { code: '100004', name: 'PAYCOM (OPAY)' },
        { code: '100033', name: 'PALMPAY' },
        { code: '058', name: 'GTBank' },
      ],
      [
        {
          code: '100004',
          name: 'Opay',
          logoUrl: 'https://cdn.example/opay.png',
        },
        {
          code: '100033',
          name: 'PalmPay',
          logoUrl: 'https://cdn.example/palmpay.png',
        },
        {
          code: '058',
          name: 'Guaranty Trust Bank',
          logoUrl: 'https://cdn.example/gtb.png',
        },
      ],
    );
    expect(merged[0].logoUrl).toBe('https://cdn.example/opay.png');
    expect(merged[1].logoUrl).toBe('https://cdn.example/palmpay.png');
    expect(merged[2].logoUrl).toBe('https://cdn.example/gtb.png');
  });
});
