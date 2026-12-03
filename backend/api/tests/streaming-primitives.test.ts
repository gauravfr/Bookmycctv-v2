import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError } from '../src/utils/api-error.js';
import { MediaMtxGateway } from '../src/modules/streams/media-gateway.service.js';
import { StreamService } from '../src/modules/streams/stream.service.js';
import { testConfig } from './helpers.js';

describe('streaming security primitives', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('fails closed when the media gateway is disabled', async () => {
    const gateway = new MediaMtxGateway(testConfig);
    await expect(gateway.provision('camera-1', 'rtsp://secret@example/cam')).rejects.toMatchObject({
      code: 'MEDIA_GATEWAY_DISABLED',
      status: 503,
    } satisfies Partial<ApiError>);
  });
  it('uses actual HLS and WHEP endpoints without query credentials', () => {
    const gateway = new MediaMtxGateway(testConfig);
    expect(gateway.playback('camera-safe', 'HLS')).toBe(
      'http://127.0.0.1:8888/camera-safe/index.m3u8',
    );
    expect(gateway.playback('camera-safe', 'WEBRTC')).toBe(
      'http://127.0.0.1:8889/camera-safe/whep',
    );
    expect(gateway.playback('camera-safe', 'HLS')).not.toContain('?');
  });
  it('preserves the working TCP source transport and waits for received media bytes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ online: true, tracks: ['H264'], bytesReceived: 1024 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    const gateway = new MediaMtxGateway({ ...testConfig, MEDIA_GATEWAY_ENABLED: true });
    await expect(gateway.provision('camera-1', 'rtsp://camera.test/live')).resolves.toMatchObject({
      online: true,
      bytesReceived: 1024,
    });
    const provision = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(JSON.parse(String(provision.body))).toMatchObject({
      sourceOnDemand: false,
      rtspTransport: 'tcp',
    });
  });
  it('uses current MediaMTX readiness and traffic fields', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ available: true, tracks2: [{ codec: 'H264' }], inboundBytes: 2048 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      }),
    ));
    const gateway = new MediaMtxGateway({ ...testConfig, MEDIA_GATEWAY_ENABLED: true });
    await expect(gateway.health('camera-1')).resolves.toEqual({
      online: true, tracks: ['H264'], bytesReceived: 2048,
    });
  });
  it('does not put camera credentials into playback descriptors', () => {
    const media = new MediaMtxGateway(testConfig);
    const service = new StreamService(testConfig, {} as never, {} as never, media);
    const descriptor = service.descriptor(
      {
        _id: {} as never,
        organizationId: {} as never,
        cameraId: { toString: () => 'camera-1' } as never,
        userId: {} as never,
        sessionId: 'session-1',
        transport: 'HLS',
        playbackMode: 'REMOTE',
        status: 'READY',
        mediaPath: 'camera-safe',
        tokenHash: 'server-only-hash',
        expiresAt: new Date(),
        lastActivityAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      'one-time-token',
    );
    const serialized = JSON.stringify(descriptor);
    expect(serialized).not.toContain('rtsp://');
    expect(serialized).not.toContain('server-only-hash');
    expect(descriptor.authorization).toEqual({ scheme: 'Bearer', token: 'one-time-token' });
  });
  it('does not expose a URL for a failed session', () => {
    const service = new StreamService(
      testConfig,
      {} as never,
      {} as never,
      new MediaMtxGateway(testConfig),
    );
    const descriptor = service.descriptor({
      _id: {} as never,
      organizationId: {} as never,
      cameraId: { toString: () => 'camera-1' } as never,
      userId: {} as never,
      sessionId: 'session-1',
      transport: 'WEBRTC',
      playbackMode: 'REMOTE',
      status: 'FAILED',
      mediaPath: 'camera-safe',
      tokenHash: 'hash',
      expiresAt: new Date(),
      lastActivityAt: new Date(),
      diagnosticCode: 'STREAM_SOURCE_NOT_READY',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect(descriptor.endpoint).toBeNull();
    expect(descriptor.diagnosticCode).toBe('STREAM_SOURCE_NOT_READY');
  });
});
