import type { Camera, Capability } from '@/types/domain';

export const readableTimestamp = (value?: string | null, now = Date.now()) => {
  if (!value) return 'Never';
  const elapsed = Math.max(0, now - new Date(value).getTime());
  if (elapsed < 60_000) return 'Just now';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)} min ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)} hr ago`;
  return new Date(value).toLocaleString();
};

export const supportedTelemetry = (camera: Camera, capability: string) =>
  camera.capabilities[capability]?.state === 'SUPPORTED' && camera.telemetry?.freshness !== 'STALE';

export const capabilityLabel = (name: string, capability: Capability) => ({
  name: name.replace(/([A-Z])/g, ' $1').replace(/^./, (value) => value.toUpperCase()),
  detail: `${capability.source} · ${capability.freshness?.toLowerCase() ?? 'freshness unknown'}`,
});
