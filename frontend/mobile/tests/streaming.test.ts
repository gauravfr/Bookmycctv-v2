import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/services/bookmycctv-api';
import { StreamSessionManager } from '../src/services/streaming';

const descriptor = (token = 'token', sessionId = 'session-1', ttlMs = 600_000) => ({
  sessionId, cameraId: 'camera-1', protocol: 'HLS' as const, playbackMode: 'REMOTE' as const,
  status: 'READY' as const, expiresAt: new Date(Date.now() + ttlMs).toISOString(),
  endpoint: 'https://media.example/hls/camera-1/index.m3u8',
  authorization: { scheme: 'Bearer' as const, token }, playerRequirements: [], diagnosticCode: null,
});

describe('persistent stream session manager', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it('single-flights concurrent starts and reuses the active session', async () => {
    const create = vi.spyOn(api, 'createStream').mockResolvedValue(descriptor());
    const manager = new StreamSessionManager();
    const [first, second] = await Promise.all([manager.start('camera-1'), manager.start('camera-1')]);
    expect(first.sessionId).toBe(second.sessionId);
    expect(create).toHaveBeenCalledOnce();
  });
  it('retains the session during grace and restores without reprovisioning', async () => {
    vi.useFakeTimers();
    const create = vi.spyOn(api, 'createStream').mockResolvedValue(descriptor());
    vi.spyOn(api, 'revokeStream').mockResolvedValue({});
    const manager = new StreamSessionManager(120_000);
    const detach = manager.attach('camera-1', () => undefined);
    await manager.start('camera-1');
    detach();
    await vi.advanceTimersByTimeAsync(60_000);
    const detachAgain = manager.attach('camera-1', () => undefined);
    await manager.start('camera-1');
    expect(create).toHaveBeenCalledOnce();
    detachAgain();
  });
  it('releases after grace but retains live preference for automatic restoration', async () => {
    vi.useFakeTimers();
    const create = vi.spyOn(api, 'createStream')
      .mockResolvedValueOnce(descriptor('one', 'session-1'))
      .mockResolvedValueOnce(descriptor('two', 'session-2'));
    const revoke = vi.spyOn(api, 'revokeStream').mockResolvedValue({});
    const manager = new StreamSessionManager(100);
    const detach = manager.attach('camera-1', () => undefined);
    await manager.start('camera-1');
    detach();
    await vi.advanceTimersByTimeAsync(101);
    expect(revoke).toHaveBeenCalledWith('session-1');
    manager.attach('camera-1', () => undefined);
    await vi.advanceTimersByTimeAsync(1);
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('refreshes tokens repeatedly while the live preference remains enabled', async () => {
    vi.useFakeTimers();
    vi.spyOn(api, 'createStream').mockResolvedValue(descriptor('initial', 'session-1', 31_000));
    const refresh = vi.spyOn(api, 'refreshStream')
      .mockImplementation(async () => descriptor(`refresh-${refresh.mock.calls.length}`, 'session-1', 31_000));
    const manager = new StreamSessionManager();
    await manager.start('camera-1');
    await vi.advanceTimersByTimeAsync(1_100);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
  it('explicit stop clears preference and revokes immediately', async () => {
    vi.spyOn(api, 'createStream').mockResolvedValue(descriptor());
    const revoke = vi.spyOn(api, 'revokeStream').mockResolvedValue({});
    const manager = new StreamSessionManager();
    await manager.start('camera-1');
    await manager.stop('camera-1');
    expect(manager.snapshot('camera-1')).toMatchObject({ enabled: false, state: 'STOPPED', descriptor: null });
    expect(revoke).toHaveBeenCalledWith('session-1');
  });
});
