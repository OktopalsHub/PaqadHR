import { redactAuditMetadata } from './redact-audit-metadata';

describe('redactAuditMetadata', () => {
  it('masks sensitive keys at any depth and keeps the rest', () => {
    const result = redactAuditMetadata({
      email: 'a@b.co',
      password: 'x',
      nested: { accessToken: 't', list: [{ apiKey: 'k', amount: 5 }], shipping: 'ok' },
      pin: '1234',
    });
    expect(result).toEqual({
      email: 'a@b.co',
      password: '[REDACTED]',
      nested: {
        accessToken: '[REDACTED]',
        list: [{ apiKey: '[REDACTED]', amount: 5 }],
        shipping: 'ok',
      },
      pin: '[REDACTED]',
    });
  });

  it('returns null for empty metadata', () => {
    expect(redactAuditMetadata(undefined)).toBeNull();
  });
});
