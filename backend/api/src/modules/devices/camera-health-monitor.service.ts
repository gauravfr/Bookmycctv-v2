import type { AppConfig } from '../../config/env.js';
import type { AppLogger } from '../../config/logger.js';
import { CameraModel, type CameraTelemetry } from '../cameras/camera.model.js';
import type { EventPipelineService } from '../security-events/event-pipeline.service.js';
import type { DeviceService } from './device.service.js';

export const telemetryAlerts = (
  telemetry: CameraTelemetry | undefined,
  lowBattery: number,
  now = new Date(),
) => {
  const current =
    telemetry?.lastSuccessfulAt !== undefined &&
    now.getTime() - new Date(telemetry.lastSuccessfulAt).getTime() <=
      telemetry.staleAfterSeconds * 1000;
  return {
    lowBattery:
      current &&
      telemetry?.battery?.percent !== undefined &&
      telemetry.battery.percent <= lowBattery,
    storageFailure: current && telemetry?.storage?.healthy === false,
    hardwareFault: current && telemetry?.hardware?.healthy === false,
  };
};

export class CameraHealthMonitorService {
  private running = false;
  private lastRunAt = 0;
  public constructor(
    private readonly config: AppConfig,
    private readonly devices: DeviceService,
    private readonly events: EventPipelineService,
    private readonly logger: AppLogger,
  ) {}
  public async tick(now = new Date()) {
    if (
      this.running ||
      now.getTime() - this.lastRunAt < this.config.CAMERA_HEALTH_POLL_INTERVAL_SECONDS * 1000
    )
      return;
    this.running = true;
    this.lastRunAt = now.getTime();
    try {
      const { transitions } = await this.devices.pollDueHealth(now);
      for (const transition of transitions)
        await this.events.ingest({
          organizationId: transition.organizationId,
          cameraId: transition.cameraId,
          eventType: transition.state === 'OFFLINE' ? 'CAMERA_OFFLINE' : 'CAMERA_ONLINE',
          source: 'HEALTH_MONITOR',
          occurredAt: transition.occurredAt,
          sourceEventId: `health:${transition.cameraId}:${transition.state}:${transition.occurredAt.toISOString()}`,
          metadata: transition.category ? { category: transition.category } : {},
        });
      const cameras = await CameraModel.find({
        deletedAt: { $exists: false },
        telemetry: { $exists: true },
      });
      for (const camera of cameras) {
        const current = telemetryAlerts(
          camera.telemetry,
          this.config.CAMERA_LOW_BATTERY_PERCENT,
          now,
        );
        const previous = camera.healthAlertStates ?? {};
        const candidates = [
          ['lowBattery', 'LOW_BATTERY'],
          ['storageFailure', 'STORAGE_FAILURE'],
          ['hardwareFault', 'HARDWARE_FAULT'],
        ] as const;
        for (const [key, eventType] of candidates) {
          if (current[key] && !previous[key])
            await this.events.ingest({
              organizationId: camera.organizationId,
              cameraId: camera._id,
              eventType,
              source: 'HEALTH_MONITOR',
              occurredAt: now,
              sourceEventId: `health:${camera._id}:${eventType}:${now.toISOString()}`,
              metadata:
                key === 'lowBattery' && camera.telemetry?.battery
                  ? { batteryPercent: camera.telemetry.battery.percent }
                  : {},
            });
        }
        camera.healthAlertStates = current;
        await camera.save();
      }
    } catch (error) {
      this.logger.error(
        { code: error instanceof Error ? error.name : 'CAMERA_HEALTH_FAILED' },
        'Camera health monitor failed',
      );
    } finally {
      this.running = false;
    }
  }
}
