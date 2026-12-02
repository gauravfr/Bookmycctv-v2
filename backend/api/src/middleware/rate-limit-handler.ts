import type { Request, Response } from 'express';
import { sendFailure } from '../utils/responses.js';

export const structuredRateLimitHandler = (req: Request, res: Response) => {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime?.getTime();
  const retryAfterSeconds = Math.max(
    1,
    resetTime ? Math.ceil((resetTime - Date.now()) / 1000) : 60,
  );
  res.setHeader('Retry-After', String(retryAfterSeconds));
  sendFailure(
    res,
    429,
    'RATE_LIMIT_EXCEEDED',
    `Too many requests. Retry after ${retryAfterSeconds} seconds.`,
    { retryAfterSeconds },
  );
};
