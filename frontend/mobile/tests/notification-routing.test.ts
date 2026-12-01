import { describe, expect, it } from 'vitest';
import { notificationRoute } from '../src/services/notification-routing';

describe('push notification routing', () => {
  it('routes a trusted event identifier to its detail screen', () => {
    expect(notificationRoute({ securityEventId: '0123456789abcdef01234567' })).toBe(
      '/alerts/0123456789abcdef01234567',
    );
  });

  it('rejects missing or malformed route data', () => {
    expect(notificationRoute({ securityEventId: '../account' })).toBeNull();
    expect(notificationRoute({})).toBeNull();
  });
});
