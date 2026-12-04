import { createServer } from 'node:net';
import { Types } from 'mongoose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CameraModel } from '../src/modules/cameras/camera.model.js';
import { MongoCameraResourceValidator } from '../src/modules/cameras/camera-resource.js';
import { ConnectorRegistry } from '../src/modules/device-connectors/vendor-connectors.js';
import { RtspProbeService } from '../src/modules/device-connectors/rtsp-probe.service.js';
import { CredentialCryptoService } from '../src/modules/devices/credential-crypto.service.js';
import { safeDevice } from '../src/modules/devices/device.model.js';
import {
  deviceRegistrationSchema,
  deviceUpdateSchema,
  fieldDefinitions,
} from '../src/modules/devices/device.schemas.js';
import {
  NetworkPolicyService,
  cidrContains,
} from '../src/modules/devices/network-policy.service.js';
import {
  directRtspCapabilities,
  discoveredCameraState,
} from '../src/modules/devices/device.service.js';
import { testConfig } from './helpers.js';

describe('device integration security and connectors', () => {
  afterEach(() => vi.restoreAllMocks());
  it('encrypts and authenticates credentials with unique AES-GCM nonces', () => {
    const crypto = new CredentialCryptoService(testConfig);
    const first = crypto.encrypt('camera-password');
    const second = crypto.encrypt('camera-password');
    expect(first.ciphertext).not.toBe('camera-password');
    expect(first.iv).not.toBe(second.iv);
    expect(crypto.decrypt(first)).toBe('camera-password');
  });
  it('rejects modified encrypted credentials', () => {
    const crypto = new CredentialCryptoService(testConfig);
    const value = crypto.encrypt('camera-password');
    value.authTag = Buffer.alloc(16).toString('base64');
    expect(() => crypto.decrypt(value)).toThrow();
  });
  it('recognizes approved IPv4 CIDRs', () => {
    expect(cidrContains('192.168.4.12', '192.168.0.0/16')).toBe(true);
    expect(cidrContains('8.8.8.8', '192.168.0.0/16')).toBe(false);
  });
  it('allows explicitly approved private destinations', async () => {
    await expect(
      new NetworkPolicyService(['192.168.0.0/16']).assertAllowed('192.168.1.20'),
    ).resolves.toEqual(['192.168.1.20']);
  });
  it('blocks loopback even if mistakenly allowlisted', async () => {
    await expect(
      new NetworkPolicyService(['127.0.0.0/8']).assertAllowed('127.0.0.1'),
    ).rejects.toMatchObject({ code: 'DEVICE_DESTINATION_DENIED' });
  });
  it('blocks metadata and link-local destinations', async () => {
    await expect(
      new NetworkPolicyService(['169.254.0.0/16']).assertAllowed('169.254.169.254'),
    ).rejects.toMatchObject({ code: 'DEVICE_DESTINATION_DENIED' });
  });
  it('selects the correct vendor adapter', () => {
    const registry = new ConnectorRegistry({ connect: vi.fn() } as never);
    expect(registry.get('DAHUA').brand).toBe('DAHUA');
    expect(registry.get('CP_PLUS').brand).toBe('CP_PLUS');
    expect(registry.get('HIKVISION').brand).toBe('HIKVISION');
  });
  it('uses documented vendor paths without assuming CP Plus firmware', () => {
    const registry = new ConnectorRegistry({ connect: vi.fn() } as never);
    const input = { customRtspPath: undefined } as never;
    expect(registry.get('DAHUA').fallbackRtspPath(input, 1, 0)).toContain('realmonitor');
    expect(registry.get('HIKVISION').fallbackRtspPath(input, 1, 0)).toContain('101');
    expect(registry.get('CP_PLUS').fallbackRtspPath(input, 1, 0)).toBeUndefined();
  });
  it('rejects invalid brands and missing LAN endpoints', () => {
    expect(() =>
      deviceRegistrationSchema.parse({
        displayName: 'Recorder',
        brand: 'OTHER',
        deviceType: 'NVR',
        connectionMethod: 'LOCAL_LAN',
        username: 'admin',
        password: 'secret',
      }),
    ).toThrow();
    expect(() =>
      deviceRegistrationSchema.parse({
        displayName: 'Recorder',
        brand: 'DAHUA',
        deviceType: 'NVR',
        connectionMethod: 'LOCAL_LAN',
        username: 'admin',
        password: 'secret',
      }),
    ).toThrow();
  });
  it('accepts direct RTSP mode only with one credential source and UDP', () => {
    const parsed = deviceRegistrationSchema.parse({
      displayName: 'Direct camera',
      brand: 'HIKVISION',
      deviceType: 'IP_CAMERA',
      connectionMethod: 'LOCAL_LAN',
      configurationMode: 'DIRECT_RTSP',
      rtspUrl: 'rtsp://camera.local/Streaming/Channels/101',
      username: 'admin',
      password: 'secret',
      streamTransport: 'UDP',
    });
    expect(parsed.configurationMode).toBe('DIRECT_RTSP');
    expect(parsed.streamTransport).toBe('UDP');
    expect(() =>
      deviceRegistrationSchema.parse({
        ...parsed,
        rtspUrl: 'rtsp://embedded:secret@camera.local/live',
      }),
    ).toThrow();
    expect(() => deviceRegistrationSchema.parse({ ...parsed, streamTransport: 'TCP' })).toThrow();
  });
  it('accepts validated editable device fields without allowing immutable ownership fields', () => {
    expect(
      deviceUpdateSchema.parse({
        displayName: 'Updated recorder',
        configurationMode: 'DIRECT_RTSP',
        authenticationRequired: true,
        rtspUrl: 'rtsp://camera.example.test/live',
        username: 'admin',
        password: 'new-secret',
      }),
    ).toMatchObject({ displayName: 'Updated recorder', configurationMode: 'DIRECT_RTSP' });
    expect(() => deviceUpdateSchema.parse({ connectionMethod: 'VENDOR_CLOUD' })).toThrow();
    expect(() => deviceUpdateSchema.parse({ organizationId: new Types.ObjectId() })).toThrow();
  });
  it('accepts open generic RTSP without credential fields', () => {
    const parsed = deviceRegistrationSchema.parse({
      displayName: 'Open stream',
      brand: 'GENERIC_RTSP',
      deviceType: 'IP_CAMERA',
      connectionMethod: 'LOCAL_LAN',
      configurationMode: 'DIRECT_RTSP',
      authenticationRequired: false,
      rtspUrl: 'rtsp://camera.example.test/live?profile=main',
      streamTransport: 'UDP',
    });
    expect(parsed.username).toBeUndefined();
    expect(parsed.password).toBeUndefined();
    expect(parsed.rtspUrl).toContain('?profile=main');
  });
  it('marks generic RTSP view capability without claiming media verification', () => {
    const capabilities = directRtspCapabilities(new Date('2026-11-26T00:00:00Z'));
    expect(capabilities.liveVideo).toMatchObject({
      state: 'SUPPORTED',
      source: 'RTSP_DESCRIBE',
    });
    expect(discoveredCameraState(false)).toEqual({
      status: 'DEGRADED',
      mediaStatus: 'UNKNOWN',
    });
    expect(discoveredCameraState(true)).toEqual({
      status: 'ONLINE',
      mediaStatus: 'ONLINE',
    });
  });
  it('rejects open-stream credentials and trailing quotes', () => {
    const base = {
      displayName: 'Open stream',
      brand: 'GENERIC_RTSP' as const,
      deviceType: 'IP_CAMERA' as const,
      connectionMethod: 'LOCAL_LAN' as const,
      configurationMode: 'DIRECT_RTSP' as const,
      authenticationRequired: false,
      streamTransport: 'UDP' as const,
    };
    expect(() =>
      deviceRegistrationSchema.parse({
        ...base,
        rtspUrl: 'rtsp://user:secret@camera.example.test/live',
      }),
    ).toThrow();
    expect(() =>
      deviceRegistrationSchema.parse({
        ...base,
        rtspUrl: 'rtsp://camera.example.test/live"',
      }),
    ).toThrow();
  });
  it('returns dynamic field requirements without credentials', () => {
    const result = fieldDefinitions('DAHUA', 'NVR', 'LOCAL_LAN');
    expect(result.fields.find((field) => field.name === 'hostname')?.required).toBe(true);
    expect(JSON.stringify(result)).not.toContain('camera-password');
  });
  it('never serializes encrypted device credentials', () => {
    const safe = safeDevice({
      _id: new Types.ObjectId(),
      organizationId: new Types.ObjectId(),
      createdBy: new Types.ObjectId(),
      displayName: 'Recorder',
      brand: 'DAHUA',
      deviceType: 'NVR',
      connectionMethod: 'LOCAL_LAN',
      hostname: '192.168.1.2',
      usernameEncrypted: { ciphertext: 'x', iv: 'y', authTag: 'z', keyId: 'k' },
      passwordEncrypted: { ciphertext: 'x', iv: 'y', authTag: 'z', keyId: 'k' },
      rtspPort: 554,
      httpPort: 80,
      onvifPort: 80,
      streamTransport: 'TCP',
      tlsEnabled: false,
      tlsVerify: true,
      connectionState: 'UNKNOWN',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(safe).not.toHaveProperty('passwordEncrypted');
    expect(safe).not.toHaveProperty('usernameEncrypted');
  });
  it('rejects assignments when a requested capability is unsupported', async () => {
    vi.spyOn(CameraModel, 'findOne').mockResolvedValue({
      capabilities: { ptz: { state: 'UNSUPPORTED' } },
    } as never);
    await expect(
      new MongoCameraResourceValidator().validate(new Types.ObjectId(), new Types.ObjectId(), [
        'camera:ptz',
      ]),
    ).rejects.toMatchObject({ code: 'CAMERA_CAPABILITY_UNAVAILABLE' });
  });
  it('accepts an assignment only for verified capability support', async () => {
    vi.spyOn(CameraModel, 'findOne').mockResolvedValue({
      capabilities: { liveVideo: { state: 'SUPPORTED' } },
    } as never);
    await expect(
      new MongoCameraResourceValidator().validate(new Types.ObjectId(), new Types.ObjectId(), [
        'camera:view',
      ]),
    ).resolves.toBeUndefined();
  });
  
it('performs bounded RTSP metadata negotiation without claiming media reception', async () => {
  const sdp =
    'v=0\r\n' +
    'm=video 0 RTP/AVP 96\r\n' +
    'a=rtpmap:96 H264/90000\r\n';

  const response =
    'RTSP/1.0 200 OK\r\n' +
    'CSeq: 1\r\n' +
    'Content-Type: application/sdp\r\n' +
    `Content-Length: ${Buffer.byteLength(sdp, 'utf8')}\r\n` +
    '\r\n' +
    sdp;

  const server = createServer((socket) =>
    socket.once('data', () => socket.end(response)),
  );

  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', resolve),
  );

  const address = server.address();

  if (!address || typeof address === 'string') {
    throw new Error('No server address');
  }

  try {
    const result = await new RtspProbeService().probe({
      host: '127.0.0.1',
      port: address.port,
      path: '/stream',
      username: 'u',
      password: 'p',
      timeoutMs: 1000,
    });

    expect(result).toMatchObject({
      reachable: true,
      authenticated: true,
      descriptionAvailable: true,
    });

    expect(result.streamAvailable).toBe(false);
    expect(result.udpSetupAccepted).toBe(false);
    expect(result.codecs).toContain('H264');
  } finally {
    server.close();
  }
});
  it('does not make UDP SETUP a prerequisite for metadata discovery', async () => {
    const server = createServer((socket) =>
      socket.once('data', () => {
        socket.end(
          'RTSP/1.0 200 OK\r\nCSeq: 1\r\nContent-Type: application/sdp\r\nContent-Length: 72\r\n\r\nv=0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\na=control:trackID=1\r\n',
        );
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No server address');
    try {
      await expect(
        new RtspProbeService().probe({
          host: '127.0.0.1',
          port: address.port,
          path: '/stream',
          username: '',
          password: '',
          timeoutMs: 1000,
        }),
      ).resolves.toMatchObject({
        descriptionAvailable: true,
        udpSetupAccepted: false,
        streamAvailable: false,
        statusCode: 200,
      });
    } finally {
      server.close();
    }
  });
});
