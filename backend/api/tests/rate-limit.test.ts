import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { testConfig, testLogger } from './helpers.js';

const appWith = (overrides: Partial<typeof testConfig> = {}) =>
  createApp({
    config: { ...testConfig, ...overrides },
    database: { isReady: () => true },
    logger: testLogger,
  });

describe('rate limiting', () => {
  it('allows ten authentication attempts per minute and structures the eleventh response', async () => {
    const app = appWith();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await request(app).post('/api/v1/auth/login').send({});
      expect(response.status).not.toBe(429);
    }
    const limited = await request(app).post('/api/v1/auth/login').send({});
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({
      success: false,
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: expect.stringMatching(/^Too many requests\. Retry after \d+ seconds\.$/),
        details: { retryAfterSeconds: expect.any(Number) },
      },
      meta: { requestId: expect.any(String) },
    });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.headers['ratelimit']).toBeTruthy();
  });

  it('resets the global counter after its configured window', async () => {
    const app = appWith({ API_RATE_LIMIT_MAX: 1, API_RATE_LIMIT_WINDOW_MS: 50 });
    expect((await request(app).get('/missing')).status).toBe(404);
    expect((await request(app).get('/missing')).status).toBe(429);
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect((await request(app).get('/missing')).status).toBe(404);
  });

  it('uses the forwarded client address only behind one trusted proxy hop', async () => {
    const app = appWith({ TRUST_PROXY: 1, API_RATE_LIMIT_MAX: 1 });
    expect((await request(app).get('/missing').set('X-Forwarded-For', '198.51.100.10')).status).toBe(404);
    expect((await request(app).get('/missing').set('X-Forwarded-For', '198.51.100.11')).status).toBe(404);
    expect((await request(app).get('/missing').set('X-Forwarded-For', '198.51.100.10')).status).toBe(429);
  });
});
