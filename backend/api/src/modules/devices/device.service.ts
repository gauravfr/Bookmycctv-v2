import type { Types } from 'mongoose';
import type { AppConfig } from '../../config/env.js';
import { ApiError } from '../../utils/api-error.js';
import type { AuditService } from '../alerts/audit.service.js';
import { CameraModel } from '../cameras/camera.model.js';
import { CameraAssignmentModel } from '../assignments/camera-assignment.model.js';
import type { ConnectorInput, ConnectionResult } from '../device-connectors/connector.types.js';
import type { ConnectorRegistry } from '../device-connectors/vendor-connectors.js';
import { RtspProbeService } from '../device-connectors/rtsp-probe.service.js';
import { VendorCloudProviderRegistry } from '../device-connectors/vendor-cloud-provider.js';
import type { CredentialCryptoService } from './credential-crypto.service.js';
import { DeviceModel, safeDevice, type DeviceRecord } from './device.model.js';
import type { NetworkPolicyService } from './network-policy.service.js';
import { StreamSessionModel } from '../streams/stream-session.model.js';
import type { MediaGateway } from '../streams/media-gateway.service.js';

export const directRtspCapabilities = (verifiedAt = new Date()) => ({
  liveVideo: { state: 'SUPPORTED' as const, source: 'RTSP_DESCRIBE', verifiedAt },
  connectivity: { state: 'SUPPORTED' as const, source: 'RTSP_DESCRIBE', verifiedAt },
});

export const discoveredCameraState = (streamMediaVerified: boolean) => ({
  status: streamMediaVerified ? ('ONLINE' as const) : ('DEGRADED' as const),
  mediaStatus: streamMediaVerified ? ('ONLINE' as const) : ('UNKNOWN' as const),
});

export class DeviceService {
  public constructor(
    private readonly config: AppConfig,
    private readonly crypto: CredentialCryptoService,
    private readonly network: NetworkPolicyService,
    private readonly connectors: ConnectorRegistry,
    private readonly audit: AuditService,
    private readonly rtsp = new RtspProbeService(),
    private readonly cloudProviders = new VendorCloudProviderRegistry(),
    private readonly media?: MediaGateway,
  ) {}
  private filter(organizationId: Types.ObjectId, id?: Types.ObjectId) {
    return { ...(id ? { _id: id } : {}), organizationId, deletedAt: { $exists: false } };
  }
  public async create(
    organizationId: Types.ObjectId,
    actorId: Types.ObjectId,
    body: Record<string, unknown>,
  ) {
    let username = String(body.username ?? '');
    let password = String(body.password ?? '');
    let sanitizedRtspUrl: string | undefined;
    if (body.configurationMode === 'DIRECT_RTSP') {
      const parsed = new URL(String(body.rtspUrl));
      await this.network.assertAllowed(parsed.hostname);
      username ||= decodeURIComponent(parsed.username);
      password ||= decodeURIComponent(parsed.password);
      parsed.username = '';
      parsed.password = '';
      sanitizedRtspUrl = parsed.toString();
    } else if (body.connectionMethod === 'LOCAL_LAN') {
      await this.network.assertAllowed(String(body.hostname));
    }
    if (body.connectionMethod === 'VENDOR_CLOUD') {
      const provider = this.cloudProviders.get(body.brand as DeviceRecord['brand']);
      throw new ApiError(
        422,
        'VENDOR_CLOUD_UNAVAILABLE',
        provider?.unavailableReason ?? 'No authorized vendor cloud integration is configured',
      );
    }
    const created = await DeviceModel.create({
      ...body,
      organizationId,
      createdBy: actorId,
      authenticationRequired:
        body.configurationMode === 'DIRECT_RTSP' ? body.authenticationRequired !== false : true,
      ...(username ? { usernameEncrypted: this.crypto.encrypt(username) } : {}),
      ...(password ? { passwordEncrypted: this.crypto.encrypt(password) } : {}),
      ...(sanitizedRtspUrl ? { rtspUrlEncrypted: this.crypto.encrypt(sanitizedRtspUrl) } : {}),
      streamTransport: 'UDP',
    });
    await this.audit.record({
      actorId,
      action: 'DEVICE_CREATED',
      targetType: 'Device',
      targetId: created.id,
      organizationId,
      metadata: {
        brand: created.brand,
        deviceType: created.deviceType,
        connectionMethod: created.connectionMethod,
      },
    });
    return safeDevice(created);
  }
  public async list(organizationId: Types.ObjectId, page: number, limit: number) {
    const filter = this.filter(organizationId);
    const [items, total] = await Promise.all([
      DeviceModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      DeviceModel.countDocuments(filter),
    ]);
    return {
      items: items.map((item) => safeDevice(item as DeviceRecord & { _id: Types.ObjectId })),
      pagination: { page, limit, total },
    };
  }
  public async getDocument(
    organizationId: Types.ObjectId,
    id: Types.ObjectId,
    credentials = false,
  ) {
    const query = DeviceModel.findOne(this.filter(organizationId, id));
    if (credentials) query.select('+usernameEncrypted +passwordEncrypted +rtspUrlEncrypted');
    const device = await query;
    if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device not found');
    return device;
  }
  public async get(organizationId: Types.ObjectId, id: Types.ObjectId) {
    const device = await this.getDocument(organizationId, id, true);
    return {
      ...safeDevice(device),
      rtspUrl:
        device.configurationMode === 'DIRECT_RTSP' && device.rtspUrlEncrypted
          ? this.crypto.decrypt(device.rtspUrlEncrypted)
          : undefined,
      credentialsConfigured: Boolean(device.usernameEncrypted && device.passwordEncrypted),
    };
  }
  public async update(
    organizationId: Types.ObjectId,
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    body: Record<string, unknown>,
  ) {
    const current = await this.getDocument(organizationId, id, true);
    const mode = (body.configurationMode ?? current.configurationMode ?? 'HOST') as
      | 'HOST'
      | 'DIRECT_RTSP';
    const authenticationRequired =
      mode === 'HOST' ? true : (body.authenticationRequired ?? current.authenticationRequired ?? true);
    const username = body.username === undefined ? undefined : String(body.username);
    const password = body.password === undefined ? undefined : String(body.password);
    if ((username === undefined) !== (password === undefined))
      throw new ApiError(422, 'DEVICE_CREDENTIALS_INCOMPLETE', 'Username and password must be updated together');
    if (username !== undefined && password !== undefined && (!username || !password))
      throw new ApiError(422, 'DEVICE_CREDENTIALS_INCOMPLETE', 'Username and password cannot be empty');
    const updates: Record<string, unknown> = {
      ...body,
      configurationMode: mode,
      authenticationRequired,
      connectionState: 'UNKNOWN',
    };
    const unset: Record<string, 1> = {
      lastConnectionErrorCategory: 1,
      lastSuccessfulConnectionAt: 1,
    };
    delete updates.username;
    delete updates.password;
    delete updates.rtspUrl;
    if (mode === 'HOST') {
      const hostname = String(body.hostname ?? current.hostname ?? '').trim();
      if (!hostname) throw new ApiError(422, 'HOSTNAME_REQUIRED', 'Hostname or IP address is required');
      await this.network.assertAllowed(hostname);
      updates.hostname = hostname;
      unset.rtspUrlEncrypted = 1;
      if (!current.usernameEncrypted && username === undefined)
        throw new ApiError(422, 'DEVICE_CREDENTIALS_REQUIRED', 'Device credentials are required');
    } else {
      delete updates.hostname;
      const rawUrl = String(
        body.rtspUrl ??
          (current.rtspUrlEncrypted ? this.crypto.decrypt(current.rtspUrlEncrypted) : ''),
      );
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw new ApiError(422, 'RTSP_URL_INVALID', 'Enter a complete RTSP URL');
      }
      if (parsed.protocol !== 'rtsp:' || !parsed.hostname)
        throw new ApiError(422, 'RTSP_URL_INVALID', 'Enter a complete rtsp:// URL');
      await this.network.assertAllowed(parsed.hostname);
      let embeddedUsername: string;
      let embeddedPassword: string;
      try {
        embeddedUsername = decodeURIComponent(parsed.username);
        embeddedPassword = decodeURIComponent(parsed.password);
      } catch {
        throw new ApiError(422, 'RTSP_URL_INVALID', 'RTSP URL credentials are not valid URL encoding');
      }
      if ((embeddedUsername || embeddedPassword) && (username !== undefined || password !== undefined))
        throw new ApiError(422, 'RTSP_CREDENTIALS_DUPLICATED', 'Use URL credentials or credential fields, not both');
      if (authenticationRequired && !embeddedUsername && !current.usernameEncrypted && username === undefined)
        throw new ApiError(422, 'DEVICE_CREDENTIALS_REQUIRED', 'RTSP credentials are required');
      if (!authenticationRequired && (embeddedUsername || embeddedPassword || username || password))
        throw new ApiError(422, 'OPEN_RTSP_CREDENTIALS_FORBIDDEN', 'Open RTSP must not include credentials');
      if (embeddedUsername || embeddedPassword) {
        if (!embeddedUsername || !embeddedPassword)
          throw new ApiError(422, 'DEVICE_CREDENTIALS_INCOMPLETE', 'Embedded RTSP credentials are incomplete');
        updates.usernameEncrypted = this.crypto.encrypt(embeddedUsername);
        updates.passwordEncrypted = this.crypto.encrypt(embeddedPassword);
      }
      parsed.username = '';
      parsed.password = '';
      updates.rtspUrlEncrypted = this.crypto.encrypt(parsed.toString());
      unset.hostname = 1;
    }
    if (username !== undefined && password !== undefined) {
      updates.usernameEncrypted = this.crypto.encrypt(username);
      updates.passwordEncrypted = this.crypto.encrypt(password);
    } else if (!authenticationRequired) {
      unset.usernameEncrypted = 1;
      unset.passwordEncrypted = 1;
    }
    const device = await DeviceModel.findOneAndUpdate(
      this.filter(organizationId, id),
      { $set: updates, $unset: unset },
      { new: true, runValidators: true },
    );
    if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device not found');
    await this.audit.record({
      actorId,
      action: 'DEVICE_UPDATED',
      targetType: 'Device',
      targetId: device.id,
      organizationId,
      metadata: {
        fields: Object.keys(body).filter((field) => !['username', 'password'].includes(field)),
      },
    });
    return safeDevice(device);
  }
  public async remove(organizationId: Types.ObjectId, actorId: Types.ObjectId, id: Types.ObjectId) {
    const now = new Date();
    const cameraIds = await CameraModel.find({ organizationId, deviceId: id })
      .distinct('_id');
    const sessions = await StreamSessionModel.find({
      organizationId,
      cameraId: { $in: cameraIds },
      status: { $in: ['PROVISIONING', 'READY'] },
    }).select('mediaPath');
    const device = await DeviceModel.findOneAndUpdate(
      this.filter(organizationId, id),
      { deletedAt: now, connectionState: 'OFFLINE' },
      { new: true },
    );
    if (!device) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device not found');
    await CameraModel.updateMany(
      { organizationId, deviceId: id, deletedAt: { $exists: false } },
      { deletedAt: now, status: 'OFFLINE', mediaStatus: 'OFFLINE' },
    );
    await CameraAssignmentModel.deleteMany({ organizationId, cameraId: { $in: cameraIds } });
    await StreamSessionModel.updateMany(
      { organizationId, cameraId: { $in: cameraIds }, status: { $in: ['PROVISIONING', 'READY'] } },
      { status: 'REVOKED', revokedAt: now },
    );
    if (this.media)
      await Promise.all(
        [...new Set(sessions.map((session) => session.mediaPath))].map((path) =>
          this.media!.remove(path).catch(() => undefined),
        ),
      );
    await this.audit.record({
      actorId,
      action: 'DEVICE_DELETED',
      targetType: 'Device',
      targetId: device.id,
      organizationId,
      metadata: { camerasDeleted: cameraIds.length, sessionsRevoked: sessions.length },
    });
  }
  private async connectorInput(
    device: Awaited<ReturnType<DeviceService['getDocument']>>,
  ): Promise<ConnectorInput> {
    if (device.connectionMethod === 'SECURE_GATEWAY')
      throw new ApiError(
        503,
        'GATEWAY_NOT_READY',
        'Secure gateway transport is not implemented yet',
      );
    if (device.configurationMode === 'DIRECT_RTSP' && device.rtspUrlEncrypted) {
      const uri = new URL(this.crypto.decrypt(device.rtspUrlEncrypted));
      await this.network.assertAllowed(uri.hostname);
      return {
        hostname: uri.hostname,
        onvifPort: device.onvifPort,
        rtspPort: Number(uri.port || device.rtspPort || 554),
        username: device.usernameEncrypted ? this.crypto.decrypt(device.usernameEncrypted) : '',
        password: device.passwordEncrypted ? this.crypto.decrypt(device.passwordEncrypted) : '',
        deviceType: device.deviceType,
        customRtspPath: `${uri.pathname}${uri.search}`,
        timeoutMs: this.config.DEVICE_CONNECT_TIMEOUT_MS,
      };
    }
    if (device.connectionMethod !== 'LOCAL_LAN' || !device.hostname)
      throw new ApiError(422, 'CONNECTION_METHOD_UNAVAILABLE', 'Connection method is unavailable');
    await this.network.assertAllowed(device.hostname);
    return {
      hostname: device.hostname,
      onvifPort: device.onvifPort,
      rtspPort: device.rtspPort,
      username: device.usernameEncrypted ? this.crypto.decrypt(device.usernameEncrypted) : '',
      password: device.passwordEncrypted ? this.crypto.decrypt(device.passwordEncrypted) : '',
      deviceType: device.deviceType,
      customRtspPath: device.customRtspPath,
      timeoutMs: this.config.DEVICE_CONNECT_TIMEOUT_MS,
    };
  }
  public async testConnection(
    organizationId: Types.ObjectId,
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    includeSensitiveDiscovery = false,
  ): Promise<ConnectionResult> {
    const device = await this.getDocument(organizationId, id, true);
    await DeviceModel.updateOne(
      { _id: id },
      { connectionState: 'CONNECTING', lastHealthCheckAt: new Date() },
    );
    await this.audit.record({
      actorId,
      action: 'DEVICE_CONNECTION_TEST_REQUESTED',
      targetType: 'Device',
      targetId: device.id,
      organizationId,
    });
    try {
      const input = await this.connectorInput(device);
      let result: ConnectionResult | undefined;
      let lastError: unknown;
      if (device.configurationMode === 'DIRECT_RTSP' && device.rtspUrlEncrypted) {
        const uri = new URL(this.crypto.decrypt(device.rtspUrlEncrypted));
        await this.network.assertAllowed(uri.hostname);
        const probe = await this.rtsp.probe({
          host: uri.hostname,
          port: Number(uri.port || device.rtspPort || 554),
          path: `${uri.pathname}${uri.search}`,
          username: device.usernameEncrypted ? this.crypto.decrypt(device.usernameEncrypted) : '',
          password: device.passwordEncrypted ? this.crypto.decrypt(device.passwordEncrypted) : '',
          timeoutMs: this.config.DEVICE_CONNECT_TIMEOUT_MS,
        });
        if (!probe.authenticated || !probe.descriptionAvailable)
          throw new ApiError(
            502,
            !probe.authenticated
              ? 'DEVICE_AUTHENTICATION_FAILED'
              : 'RTSP_METADATA_UNAVAILABLE',
            !probe.authenticated
              ? 'The CCTV device rejected the supplied credentials.'
              : 'The RTSP stream did not provide an authenticated video description.',
          );
        result = {
          networkReachable: probe.reachable,
          authenticationSuccessful: probe.authenticated,
          deviceInformationDiscovered: false,
          channelsDiscovered: true,
          streamUriObtained: true,
          streamMediaVerified: false,
          device: {},
          profiles: [
            {
              token: 'direct-rtsp',
              channelId: 'direct-rtsp',
              name: device.displayName,
              codec: probe.codecs.join(', ') || undefined,
              streamUri: this.crypto.decrypt(device.rtspUrlEncrypted),
              capabilities: directRtspCapabilities(),
            },
          ],
          warnings: [
            'RTSP authentication was verified, but UDP media negotiation requires the media gateway.',
            'Direct RTSP mode does not provide ONVIF device metadata or PTZ discovery.',
          ],
        };
      }
      for (
        let attempt = 0;
        !result && attempt <= this.config.DEVICE_CONNECT_RETRIES;
        attempt += 1
      ) {
        try {
          result = await this.connectors.get(device.brand).connect(input);
          break;
        } catch (error) {
          lastError = error;
          if (attempt < this.config.DEVICE_CONNECT_RETRIES)
            await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
        }
      }
      if (!result) throw lastError;
      const firstStream = result.profiles.find((profile) => profile.streamUri)?.streamUri;
      if (firstStream) {
        try {
          const uri = new URL(firstStream);
          await this.network.assertAllowed(uri.hostname);
          const probe = await this.rtsp.probe({
            host: uri.hostname,
            port: Number(uri.port || device.rtspPort),
            path: `${uri.pathname}${uri.search}`,
            username: input.username,
            password: input.password,
            timeoutMs: this.config.DEVICE_CONNECT_TIMEOUT_MS,
          });
          if (probe.descriptionAvailable)
            result.warnings.push(
              'RTSP metadata and authentication succeeded; UDP media remains pending until gateway playback.',
            );
        } catch {
          result.warnings.push('RTSP media negotiation was not verified');
        }
      }
      const now = new Date();
      await DeviceModel.updateOne(
        { _id: id },
        {
          $set: {
            connectionState:
              result.channelsDiscovered && result.streamMediaVerified ? 'ONLINE' : 'DEGRADED',
            lastSuccessfulConnectionAt: now,
            lastHealthCheckAt: now,
            model: result.device.model ?? device.model,
            firmwareVersion: result.device.firmwareVersion ?? device.firmwareVersion,
            serialNumber: result.device.serialNumber ?? device.serialNumber,
          },
          $unset: { lastConnectionErrorCategory: 1 },
        },
      );
      await this.audit.record({
        actorId,
        action: 'DEVICE_CONNECTION_TEST_SUCCEEDED',
        targetType: 'Device',
        targetId: device.id,
        organizationId,
        metadata: {
          channelsDiscovered: result.profiles.length,
          streamUriObtained: result.streamUriObtained,
          streamMediaVerified: result.streamMediaVerified,
        },
      });
      if (includeSensitiveDiscovery) return result;
      return {
        ...result,
        profiles: result.profiles.map(
          ({ streamUri: _stream, snapshotUri: _snapshot, ...profile }) => {
            void _stream;
            void _snapshot;
            return profile;
          },
        ),
      };
    } catch (error) {
      const category =
        error instanceof ApiError
          ? error.code
          : /401|auth/i.test(error instanceof Error ? error.message : '')
            ? 'AUTHENTICATION_FAILED'
            : /timeout/i.test(error instanceof Error ? error.message : '')
              ? 'NETWORK_TIMEOUT'
              : 'CONNECTION_FAILED';
      await DeviceModel.updateOne(
        { _id: id },
        {
          connectionState: category === 'GATEWAY_NOT_READY' ? 'GATEWAY_NOT_READY' : 'OFFLINE',
          lastConnectionErrorCategory: category,
          lastHealthCheckAt: new Date(),
        },
      );
      await this.audit.record({
        actorId,
        action: 'DEVICE_CONNECTION_TEST_FAILED',
        targetType: 'Device',
        targetId: device.id,
        organizationId,
        metadata: { category },
      });
      throw error instanceof ApiError
        ? error
        : new ApiError(502, category, 'Authenticated device connection failed');
    }
  }
  public async discover(
    organizationId: Types.ObjectId,
    actorId: Types.ObjectId,
    id: Types.ObjectId,
  ) {
    const result = await this.testConnection(organizationId, actorId, id, true);
    const now = new Date();
    const seen: string[] = [];
    let created = 0;
    let updated = 0;
    for (const profile of result.profiles) {
      seen.push(profile.channelId);
      const existing = await CameraModel.findOne({
        organizationId,
        deviceId: id,
        channelId: profile.channelId,
      });
      const profiles = [
        {
          token: profile.token,
          name: profile.name,
          codec: profile.codec,
          width: profile.width,
          height: profile.height,
          ...(profile.streamUri
            ? { streamUriEncrypted: this.crypto.encrypt(profile.streamUri) }
            : {}),
          ...(profile.snapshotUri
            ? { snapshotUriEncrypted: this.crypto.encrypt(profile.snapshotUri) }
            : {}),
        },
      ];
      const cameraState = discoveredCameraState(result.streamMediaVerified);
      if (existing) {
        existing.profiles = profiles;
        existing.capabilities = profile.capabilities;
        existing.status = cameraState.status;
        existing.mediaStatus = cameraState.mediaStatus;
        existing.lastSeenAt = now;
        existing.deviceInformation = result.device;
        existing.telemetry = {
          source: profile.capabilities.connectivity?.source ?? 'DEVICE_DISCOVERY',
          lastAttemptAt: now,
          lastSuccessfulAt: now,
          staleAfterSeconds: this.config.CAMERA_TELEMETRY_STALE_AFTER_SECONDS,
          connectivity: { reachable: true },
        };
        existing.missingSince = undefined;
        existing.deletedAt = undefined;
        if (!existing.administratorNamed)
          existing.displayName = profile.name ?? `Channel ${profile.channelId}`;
        await existing.save();
        updated += 1;
      } else {
        await CameraModel.create({
          organizationId,
          deviceId: id,
          channelId: profile.channelId,
          displayName: profile.name ?? `Channel ${profile.channelId}`,
          administratorNamed: false,
          profiles,
          ...cameraState,
          capabilities: profile.capabilities,
          deviceInformation: result.device,
          telemetry: {
            source: profile.capabilities.connectivity?.source ?? 'DEVICE_DISCOVERY',
            lastAttemptAt: now,
            lastSuccessfulAt: now,
            staleAfterSeconds: this.config.CAMERA_TELEMETRY_STALE_AFTER_SECONDS,
            connectivity: { reachable: true },
          },
          lastSeenAt: now,
        });
        created += 1;
      }
    }
    await CameraModel.updateMany(
      { organizationId, deviceId: id, channelId: { $nin: seen }, deletedAt: { $exists: false } },
      { status: 'OFFLINE', missingSince: now },
    );
    await this.audit.record({
      actorId,
      action: 'CAMERA_CHANNELS_DISCOVERED',
      targetType: 'Device',
      targetId: id.toString(),
      organizationId,
      metadata: { created, updated, missingMarked: true },
    });
    return { created, updated, channels: seen.length, warnings: result.warnings };
  }
  public async pollDueHealth(now = new Date(), limit = 10) {
    const dueBefore = new Date(
      now.getTime() - this.config.CAMERA_HEALTH_POLL_INTERVAL_SECONDS * 1000,
    );
    const devices = await DeviceModel.find({
      deletedAt: { $exists: false },
      connectionMethod: 'LOCAL_LAN',
      $or: [{ lastHealthCheckAt: { $exists: false } }, { lastHealthCheckAt: { $lte: dueBefore } }],
    })
      .select('+usernameEncrypted +passwordEncrypted')
      .sort({ lastHealthCheckAt: 1 })
      .limit(limit);
    const transitions: Array<{
      organizationId: Types.ObjectId;
      cameraId: Types.ObjectId;
      state: 'ONLINE' | 'OFFLINE';
      category?: string;
      occurredAt: Date;
    }> = [];
    for (const device of devices) {
      try {
        const input = await this.connectorInput(device);
        const result = await this.connectors.get(device.brand).connect(input);
        await DeviceModel.updateOne(
          { _id: device._id },
          {
            connectionState: result.channelsDiscovered ? 'ONLINE' : 'DEGRADED',
            consecutiveHealthFailures: 0,
            lastHealthCheckAt: now,
            lastSuccessfulConnectionAt: now,
            $unset: { lastConnectionErrorCategory: 1 },
          },
        );
        const cameras = await CameraModel.find({
          organizationId: device.organizationId,
          deviceId: device._id,
          deletedAt: { $exists: false },
        });
        for (const camera of cameras) {
          const wasOffline = camera.status === 'OFFLINE';
          const observed = result.profiles.find(
            (profile) => profile.channelId === camera.channelId,
          );
          camera.status = result.channelsDiscovered ? 'ONLINE' : 'DEGRADED';
          camera.lastSeenAt = now;
          camera.deviceInformation = result.device;
          if (observed) camera.capabilities = observed.capabilities;
          camera.telemetry = {
            ...(camera.telemetry ?? {}),
            source: 'HEALTH_MONITOR',
            lastAttemptAt: now,
            lastSuccessfulAt: now,
            staleAfterSeconds: this.config.CAMERA_TELEMETRY_STALE_AFTER_SECONDS,
            connectivity: { reachable: true },
          };
          await camera.save();
          if (wasOffline && camera.status === 'ONLINE')
            transitions.push({
              organizationId: device.organizationId,
              cameraId: camera._id,
              state: 'ONLINE',
              occurredAt: now,
            });
        }
      } catch (error) {
        const failures = (device.consecutiveHealthFailures ?? 0) + 1;
        const category = /timeout/i.test(error instanceof Error ? error.message : '')
          ? 'NETWORK_TIMEOUT'
          : /401|auth/i.test(error instanceof Error ? error.message : '')
            ? 'AUTHENTICATION_FAILED'
            : 'CONNECTION_FAILED';
        const offline = failures >= this.config.OFFLINE_FAILURE_THRESHOLD;
        await DeviceModel.updateOne(
          { _id: device._id },
          {
            connectionState: offline ? 'OFFLINE' : 'DEGRADED',
            consecutiveHealthFailures: failures,
            lastHealthCheckAt: now,
            lastConnectionErrorCategory: category,
          },
        );
        const cameras = await CameraModel.find({
          organizationId: device.organizationId,
          deviceId: device._id,
          deletedAt: { $exists: false },
        });
        for (const camera of cameras) {
          const wasOffline = camera.status === 'OFFLINE';
          camera.status = offline ? 'OFFLINE' : 'DEGRADED';
          camera.telemetry = {
            ...(camera.telemetry ?? {}),
            source: 'HEALTH_MONITOR',
            lastAttemptAt: now,
            staleAfterSeconds: this.config.CAMERA_TELEMETRY_STALE_AFTER_SECONDS,
            connectivity: { reachable: false },
          };
          await camera.save();
          if (offline && !wasOffline)
            transitions.push({
              organizationId: device.organizationId,
              cameraId: camera._id,
              state: 'OFFLINE',
              category,
              occurredAt: now,
            });
        }
      }
    }
    return { checked: devices.length, transitions };
  }
}
