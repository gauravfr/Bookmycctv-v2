import { describe, expect, it } from 'vitest';
import { isQuietTime, receiptOutcome } from '../src/modules/notifications/notification.service.js';

describe('notification delivery rules', () => {
  it('handles overnight quiet hours in the configured timezone', () => {
    const preference = { quietHours: { start: '22:00', end: '07:00' }, timeZone: 'Asia/Kolkata' };
    expect(isQuietTime(new Date('2026-11-01T18:00:00Z'), preference)).toBe(true);
    expect(isQuietTime(new Date('2026-11-01T08:00:00Z'), preference)).toBe(false);
  });

  it('classifies provider receipts without exposing push tokens', () => {
    expect(
      receiptOutcome(
        [
          { id: 'ok-ticket', tokenId: 'token-record-1' },
          { id: 'bad-ticket', tokenId: 'token-record-2' },
        ],
        {
          'ok-ticket': { status: 'ok' },
          'bad-ticket': { status: 'error', details: { error: 'DeviceNotRegistered' } },
        },
      ),
    ).toEqual({ missing: [], invalidTokenIds: ['token-record-2'], confirmed: true });
  });

  it('keeps a receipt job retryable while Expo has not returned every receipt', () => {
    expect(receiptOutcome([{ id: 'pending', tokenId: 'token-record' }], {}).missing).toEqual([
      'pending',
    ]);
  });
});
