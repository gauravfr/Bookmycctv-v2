import { describe, expect, it } from 'vitest';
import { telemetryAlerts } from '../src/modules/devices/camera-health-monitor.service.js';

describe('camera health telemetry alerts', () => {
  it('does not fabricate alerts when telemetry is unavailable', () => {
    expect(telemetryAlerts(undefined, 20)).toEqual({
      lowBattery: false,
      storageFailure: false,
      hardwareFault: false,
    });
  });

  it('alerts only from explicitly reported unhealthy values', () => {
    expect(
      telemetryAlerts(
        {
          source: 'VENDOR_API',
          lastAttemptAt: new Date(),
          lastSuccessfulAt: new Date(),
          staleAfterSeconds: 180,
          battery: { percent: 15, charging: false },
          storage: { healthy: false },
          hardware: { healthy: false, faultCodes: ['SENSOR_FAULT'] },
        },
        20,
      ),
    ).toEqual({ lowBattery: true, storageFailure: true, hardwareFault: true });
  });

  it('does not treat missing storage or hardware fields as faults', () => {
    expect(
      telemetryAlerts(
        {
          source: 'ONVIF',
          lastAttemptAt: new Date(),
          lastSuccessfulAt: new Date(),
          staleAfterSeconds: 180,
          connectivity: { reachable: true },
        },
        20,
      ),
    ).toEqual({ lowBattery: false, storageFailure: false, hardwareFault: false });
  });

  it('does not alert from stale telemetry', () => {
    expect(
      telemetryAlerts(
        {
          source: 'VENDOR_API',
          lastAttemptAt: new Date('2026-11-02T09:00:00Z'),
          lastSuccessfulAt: new Date('2026-11-02T09:00:00Z'),
          staleAfterSeconds: 180,
          battery: { percent: 5 },
        },
        20,
        new Date('2026-11-02T10:00:00Z'),
      ),
    ).toEqual({ lowBattery: false, storageFailure: false, hardwareFault: false });
  });
});
