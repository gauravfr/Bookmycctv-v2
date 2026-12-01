import { Schema, model, type Types } from 'mongoose';
export const capabilityStates = [
  'SUPPORTED',
  'UNSUPPORTED',
  'UNKNOWN',
  'REQUIRES_CONFIGURATION',
] as const;
export interface Capability {
  state: (typeof capabilityStates)[number];
  source: string;
  verifiedAt?: Date;
}
export interface CameraTelemetry {
  source: string;
  lastAttemptAt: Date;
  lastSuccessfulAt?: Date;
  staleAfterSeconds: number;
  connectivity?: { reachable: boolean; latencyMs?: number };
  battery?: { percent: number; charging?: boolean };
  storage?: { totalBytes?: number; freeBytes?: number; healthy?: boolean };
  nightVision?: { active: boolean };
  hardware?: { healthy: boolean; faultCodes: string[] };
}
export interface CameraRecord {
  organizationId: Types.ObjectId;
  deviceId: Types.ObjectId;
  channelId: string;
  displayName: string;
  administratorNamed: boolean;
  profiles: Array<{
    token: string;
    name?: string;
    codec?: string;
    width?: number;
    height?: number;
    streamUriEncrypted?: unknown;
    snapshotUriEncrypted?: unknown;
  }>;
  status: 'ONLINE' | 'OFFLINE' | 'DEGRADED' | 'UNKNOWN' | 'CONNECTING';
  mediaStatus?: 'ONLINE' | 'OFFLINE' | 'DEGRADED' | 'UNKNOWN' | 'CONNECTING';
  lastSuccessfulVideoAt?: Date;
  lastMediaErrorCategory?: string;
  capabilities: Map<string, Capability> | Record<string, Capability>;
  telemetry?: CameraTelemetry;
  deviceInformation?: {
    manufacturer?: string;
    model?: string;
    firmwareVersion?: string;
    serialNumber?: string;
  };
  healthAlertStates?: {
    lowBattery?: boolean;
    storageFailure?: boolean;
    hardwareFault?: boolean;
  };
  lastSeenAt?: Date;
  missingSince?: Date;
  deletedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
const capabilitySchema = new Schema<Capability>(
  {
    state: { type: String, enum: capabilityStates, required: true },
    source: { type: String, required: true },
    verifiedAt: Date,
  },
  { _id: false },
);
const profileSchema = new Schema(
  {
    token: { type: String, required: true },
    name: String,
    codec: String,
    width: Number,
    height: Number,
    streamUriEncrypted: Schema.Types.Mixed,
    snapshotUriEncrypted: Schema.Types.Mixed,
  },
  { _id: false },
);

const telemetrySchema = new Schema<CameraTelemetry>(
  {
    source: { type: String, required: true },
    lastAttemptAt: { type: Date, required: true },
    lastSuccessfulAt: Date,
    staleAfterSeconds: { type: Number, min: 30, required: true },

    connectivity: {
      type: new Schema(
        {
          reachable: { type: Boolean, required: true },
          latencyMs: { type: Number, min: 0 },
        },
        { _id: false },
      ),
      default: undefined,
    },

    battery: {
      type: new Schema(
        {
          percent: { type: Number, min: 0, max: 100, required: true },
          charging: Boolean,
        },
        { _id: false },
      ),
      default: undefined,
    },

    storage: {
      type: new Schema(
        {
          totalBytes: { type: Number, min: 0 },
          freeBytes: { type: Number, min: 0 },
          healthy: Boolean,
        },
        { _id: false },
      ),
      default: undefined,
    },

    nightVision: {
      type: new Schema(
        {
          active: { type: Boolean, required: true },
        },
        { _id: false },
      ),
      default: undefined,
    },

    hardware: {
      type: new Schema(
        {
          healthy: { type: Boolean, required: true },
          faultCodes: [String],
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { _id: false },
);

const schema = new Schema<CameraRecord>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true, index: true },
    deviceId: { type: Schema.Types.ObjectId, required: true, index: true },
    channelId: { type: String, required: true },
    displayName: { type: String, required: true },
    administratorNamed: { type: Boolean, default: false },
    profiles: { type: [profileSchema], default: [] },
    status: {
      type: String,
      enum: ['ONLINE', 'OFFLINE', 'DEGRADED', 'UNKNOWN', 'CONNECTING'],
      default: 'UNKNOWN',
    },
    mediaStatus: {
      type: String,
      enum: ['ONLINE', 'OFFLINE', 'DEGRADED', 'UNKNOWN', 'CONNECTING'],
      default: 'UNKNOWN',
    },
    lastSuccessfulVideoAt: Date,
    lastMediaErrorCategory: String,
    capabilities: { type: Map, of: capabilitySchema, default: {} },
    telemetry: telemetrySchema,
    deviceInformation: {
      manufacturer: String,
      model: String,
      firmwareVersion: String,
      serialNumber: String,
    },
    healthAlertStates: {
      lowBattery: { type: Boolean, default: false },
      storageFailure: { type: Boolean, default: false },
      hardwareFault: { type: Boolean, default: false },
    },
    lastSeenAt: Date,
    missingSince: Date,
    deletedAt: Date,
  },
  { timestamps: true, versionKey: false },
);
schema.index({ organizationId: 1, deviceId: 1, channelId: 1 }, { unique: true });
schema.index({ organizationId: 1, status: 1, deletedAt: 1 });
export const CameraModel = model<CameraRecord>('Camera', schema);
export const capabilityValue = (
  capabilities: Map<string, Capability> | Record<string, Capability>,
  name: string,
): Capability | undefined =>
  capabilities instanceof Map ? capabilities.get(name) : capabilities[name];

export const serializedCapabilities = (
  capabilities: Map<string, Capability> | Record<string, Capability>,
): Record<string, Capability> =>
  capabilities instanceof Map ? Object.fromEntries(capabilities.entries()) : { ...capabilities };
const plainCapability = (capability: Capability) =>
  (capability as Capability & { toObject?: () => Capability }).toObject?.() ?? capability;
const plainTelemetry = (telemetry: CameraTelemetry) =>
  (telemetry as CameraTelemetry & { toObject?: () => CameraTelemetry }).toObject?.() ?? telemetry;
export const safeCamera = (camera: CameraRecord & { _id: Types.ObjectId }) => {
  const telemetry = camera.telemetry ? plainTelemetry(camera.telemetry) : undefined;
  return {
    id: camera._id.toString(),
    deviceId: camera.deviceId.toString(),
    channelId: camera.channelId,
    displayName: camera.displayName,
    profiles: camera.profiles.map((profile) => ({
      token: profile.token,
      name: profile.name,
      codec: profile.codec,
      width: profile.width,
      height: profile.height,
    })),
    status: camera.status,
    mediaStatus: camera.mediaStatus ?? 'UNKNOWN',
    lastSuccessfulVideoAt: camera.lastSuccessfulVideoAt ?? null,
    lastMediaErrorCategory: camera.lastMediaErrorCategory ?? null,
    capabilities: Object.fromEntries(
      Object.entries(serializedCapabilities(camera.capabilities)).map(([name, rawCapability]) => {
        const capability = plainCapability(rawCapability);
        return [
          name,
          {
            ...capability,
            freshness:
              capability.verifiedAt && telemetry?.staleAfterSeconds
                ? Date.now() - new Date(capability.verifiedAt).getTime() >
                  telemetry.staleAfterSeconds * 1000
                  ? 'STALE'
                  : 'CURRENT'
                : 'UNKNOWN',
          },
        ];
      }),
    ),
    telemetry: telemetry
      ? {
          ...telemetry,
          freshness: telemetry.lastSuccessfulAt
            ? Date.now() - new Date(telemetry.lastSuccessfulAt).getTime() >
              telemetry.staleAfterSeconds * 1000
              ? 'STALE'
              : 'CURRENT'
            : 'UNAVAILABLE',
        }
      : null,
    deviceInformation: camera.deviceInformation ?? null,
    audio: {
      input: capabilityValue(camera.capabilities, 'audioInput')?.state ?? 'UNKNOWN',
      output: capabilityValue(camera.capabilities, 'audioOutput')?.state ?? 'UNKNOWN',
      twoWay: 'UNSUPPORTED',
      talkbackImplemented: false,
      codec: null,
      transport: null,
    },
    lastSeenAt: camera.lastSeenAt ?? null,
    createdAt: camera.createdAt,
    updatedAt: camera.updatedAt,
  };
};
