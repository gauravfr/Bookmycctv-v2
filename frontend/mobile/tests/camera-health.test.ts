import { describe, expect, it } from 'vitest';
import { readableTimestamp, supportedTelemetry } from '../src/features/camera-health';
import type { Camera } from '../src/types/domain';

const camera = (overrides: Partial<Camera> = {}): Camera => ({
  id: 'camera-1',
  deviceId: 'device-1',
  channelId: '1',
  displayName: 'Entrance',
  profiles: [],
  status: 'ONLINE',
  mediaStatus: 'ONLINE',
  capabilities: {},
  lastSeenAt: null,
  telemetry: null,
  deviceInformation: null,
  ...overrides,
});

describe('camera health presentation', () => {
  it('formats recent timestamps without implying exact telemetry', () => {
    const now = new Date('2026-11-02T10:00:00.000Z').getTime();
    expect(readableTimestamp('2026-11-02T09:59:45.000Z', now)).toBe('Just now');
    expect(readableTimestamp('2026-11-02T09:55:00.000Z', now)).toBe('5 min ago');
    expect(readableTimestamp(null, now)).toBe('Never');
  });

  it('shows telemetry only when capability support is verified and data is current', () => {
    expect(
      supportedTelemetry(
        camera({
          capabilities: { battery: { state: 'SUPPORTED', source: 'VENDOR_API' } },
          telemetry: {
            source: 'VENDOR_API',
            lastAttemptAt: '2026-11-02T10:00:00.000Z',
            lastSuccessfulAt: '2026-11-02T10:00:00.000Z',
            staleAfterSeconds: 180,
            freshness: 'CURRENT',
            battery: { percent: 70 },
          },
        }),
        'battery',
      ),
    ).toBe(true);
    expect(
      supportedTelemetry(
        camera({ capabilities: { battery: { state: 'UNKNOWN', source: 'RTSP_DESCRIBE' } } }),
        'battery',
      ),
    ).toBe(false);
  });
});
