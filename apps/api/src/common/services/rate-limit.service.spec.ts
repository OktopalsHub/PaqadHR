import { RateLimitService } from './rate-limit.service';

describe('RateLimitService.checkRateLimit', () => {
  let service: RateLimitService;

  beforeEach(() => {
    service = new RateLimitService();
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  it('allows requests up to the limit and blocks the one after it', async () => {
    const config = { rules: [{ windowMs: 60_000, maxRequests: 2 }] };

    const first = await service.checkRateLimit('single-rule', config);
    const second = await service.checkRateLimit('single-rule', config);
    const third = await service.checkRateLimit('single-rule', config);

    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);
    expect(third.allowed).toBe(false);
    expect(third.remaining).toBe(0);
    expect(third.retryAfter).toBeGreaterThan(0);
  });

  it('enforces every rule of a multi-rule config', async () => {
    const config = {
      rules: [
        { windowMs: 60_000, maxRequests: 5 },
        { windowMs: 60_000, maxRequests: 2 },
      ],
    };

    await service.checkRateLimit('multi-rule', config);
    await service.checkRateLimit('multi-rule', config);
    const third = await service.checkRateLimit('multi-rule', config);

    expect(third.allowed).toBe(false);
    expect(third.remaining).toBe(0);
  });

  it('keeps buckets of different keys independent', async () => {
    const config = { rules: [{ windowMs: 60_000, maxRequests: 1 }] };

    const first = await service.checkRateLimit('key-a', config);
    const other = await service.checkRateLimit('key-b', config);
    const repeated = await service.checkRateLimit('key-a', config);

    expect(first.allowed).toBe(true);
    expect(other.allowed).toBe(true);
    expect(repeated.allowed).toBe(false);
  });
});

describe('RateLimitService edge cases', () => {
  let service: RateLimitService;
  beforeEach(() => {
    service = new RateLimitService();
  });
  afterEach(() => service.onModuleDestroy());

  it('treats maxRequests 0 as block-all, not as the default of 100', async () => {
    const result = await service.checkRateLimit('zero-max', {
      rules: [{ windowMs: 60_000, maxRequests: 0 }],
    });
    expect(result.allowed).toBe(false);
  });

  it('does not extend an active lockout when more failures arrive', async () => {
    jest.useFakeTimers();
    try {
      const first = await service.recordLockoutFailure('lock', 1, 1_000);
      jest.advanceTimersByTime(900);
      const second = await service.recordLockoutFailure('lock', 1, 1_000);
      expect(second.lockedUntil).toBe(first.lockedUntil);
      jest.advanceTimersByTime(200);
      expect(service.isLocked(await service.getLockout('lock'))).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('RateLimitService sliding window and failure modes', () => {
  afterEach(() => jest.useRealTimers());

  it('does not allow a burst across a window boundary', async () => {
    jest.useFakeTimers();
    const service = new RateLimitService();
    try {
      const config = { rules: [{ windowMs: 1_000, maxRequests: 2 }] };
      // A fixed window opened by the first request would reset at +1100 and admit this burst.
      jest.setSystemTime(10_000_100);
      expect((await service.checkRateLimit('slide', config)).allowed).toBe(true);
      jest.setSystemTime(10_000_950);
      expect((await service.checkRateLimit('slide', config)).allowed).toBe(true);
      jest.setSystemTime(10_001_101);
      const burst = await service.checkRateLimit('slide', config);
      expect(burst.allowed).toBe(false);
      expect(burst.retryAfter).toBeGreaterThan(0);
      jest.setSystemTime(10_002_300);
      expect((await service.checkRateLimit('slide', config)).allowed).toBe(true);
    } finally {
      service.onModuleDestroy();
    }
  });

  it('clearRateLimit resets the key without touching similar keys', async () => {
    const service = new RateLimitService();
    try {
      const config = { rules: [{ windowMs: 60_000, maxRequests: 1 }] };
      await service.checkRateLimit('clear:a', config);
      await service.checkRateLimit('clear:a:b', config);
      await service.clearRateLimit('clear:a');
      expect((await service.checkRateLimit('clear:a', config)).allowed).toBe(true);
      expect((await service.checkRateLimit('clear:a:b', config)).allowed).toBe(false);
    } finally {
      service.onModuleDestroy();
    }
  });

  describe('when the database is unreachable', () => {
    const originalEnv = process.env.NODE_ENV;
    let service: RateLimitService;

    beforeEach(() => {
      process.env.NODE_ENV = 'production';
      const broken = { query: jest.fn().mockRejectedValue(new Error('db down')) };
      service = new RateLimitService(broken as never);
    });
    afterEach(() => {
      process.env.NODE_ENV = originalEnv;
      service.onModuleDestroy();
    });

    it('falls back to memory by default', async () => {
      const result = await service.checkRateLimit('open', {
        rules: [{ windowMs: 60_000, maxRequests: 1 }],
      });
      expect(result.allowed).toBe(true);
    });

    it('denies when the config is failClosed', async () => {
      const result = await service.checkRateLimit('closed', {
        rules: [{ windowMs: 60_000, maxRequests: 100 }],
        failClosed: true,
      });
      expect(result.allowed).toBe(false);
      expect(result.retryAfter).toBeGreaterThan(0);
    });

    it('treats an unreadable lockout as locked', async () => {
      expect(service.isLocked(await service.getLockout('victim'))).toBe(true);
    });
  });
});
