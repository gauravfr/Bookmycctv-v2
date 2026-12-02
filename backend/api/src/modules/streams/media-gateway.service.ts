import type { AppConfig } from '../../config/env.js';
import { ApiError } from '../../utils/api-error.js';
export interface MediaPathHealth {
  online: boolean;
  tracks: string[];
  bytesReceived?: number;
}
export interface MediaGateway {
  provision(path: string, source: string): Promise<MediaPathHealth>;
  health(path: string): Promise<MediaPathHealth>;
  remove(path: string): Promise<void>;
  playback(path: string, transport: 'WEBRTC' | 'HLS'): string;
}
export class MediaMtxGateway implements MediaGateway {
  private readonly auth: string;
  private readonly provisions = new Map<string, Promise<MediaPathHealth>>();
  public constructor(private readonly config: AppConfig) {
    this.auth = `Basic ${Buffer.from(`${config.MEDIA_GATEWAY_API_USER}:${config.MEDIA_GATEWAY_API_PASSWORD}`).toString('base64')}`;
  }
  private async request(path: string, init?: RequestInit, allowNotFound = false) {
    if (!this.config.MEDIA_GATEWAY_ENABLED)
      throw new ApiError(503, 'MEDIA_GATEWAY_DISABLED', 'Media gateway is not enabled');
    const response = await fetch(`${this.config.MEDIA_GATEWAY_API_URL}${path}`, {
      ...init,
      headers: {
        authorization: this.auth,
        'content-type': 'application/json',
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(this.config.STREAM_START_TIMEOUT_MS),
    }).catch(() => {
      throw new ApiError(503, 'MEDIA_GATEWAY_UNAVAILABLE', 'Media gateway is unavailable');
    });
    if (allowNotFound && response.status === 404) return undefined;
    if (!response.ok)
      throw new ApiError(
        503,
        'MEDIA_GATEWAY_REJECTED',
        'Media gateway could not provision the stream',
      );
    return response.status === 204 ? {} : response.json();
  }
  private async provisionOnce(path: string, source: string) {
    const pathEndpoint = `/v3/paths/get/${encodeURIComponent(path)}`;
    const existingBody = await this.request(pathEndpoint, undefined, true);
    const existing = existingBody ? this.parseHealth(existingBody) : undefined;
    if (existing?.online && existing.tracks.length && (existing.bytesReceived ?? 0) > 0) return existing;
    const config = {
      source,
      sourceOnDemand: false,
      sourceOnDemandStartTimeout: `${this.config.STREAM_START_TIMEOUT_MS}ms`,
      rtspTransport: 'tcp',
    };
    await this.request(`/v3/config/paths/${existingBody ? 'patch' : 'add'}/${encodeURIComponent(path)}`, {
      method: existingBody ? 'PATCH' : 'POST',
      body: JSON.stringify(config),
    });
    const deadline = Date.now() + this.config.STREAM_START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const h = await this.health(path).catch(
        (): MediaPathHealth => ({ online: false, tracks: [], bytesReceived: 0 }),
      );
      if (h.online && h.tracks.length && (h.bytesReceived ?? 0) > 0) return h;
      await new Promise((r) => setTimeout(r, 350));
    }
    await this.remove(path).catch(() => undefined);
    throw new ApiError(
      503,
      'STREAM_SOURCE_NOT_READY',
      'The camera did not deliver UDP media packets before the startup timeout',
    );
  }
  public async provision(path: string, source: string) {
    const running = this.provisions.get(path);
    if (running) return running;
    const operation = this.provisionOnce(path, source).finally(() => this.provisions.delete(path));
    this.provisions.set(path, operation);
    return operation;
  }
  private parseHealth(value: unknown): MediaPathHealth {
    const body = value as {
      available?: boolean;
      online?: boolean;
      ready?: boolean;
      tracks?: string[];
      tracks2?: Array<string | { codec?: string; type?: string }>;
      bytesReceived?: number;
      inboundBytes?: number;
    };
    const tracks = body.tracks ?? body.tracks2?.map((track) =>
      typeof track === 'string' ? track : (track.codec ?? track.type ?? 'unknown'),
    ) ?? [];
    return {
      online: body.available === true || body.online === true || body.ready === true,
      tracks,
      bytesReceived: body.inboundBytes ?? body.bytesReceived ?? 0,
    };
  }
  public async health(path: string) {
    return this.parseHealth(await this.request(`/v3/paths/get/${encodeURIComponent(path)}`));
  }
  public async remove(path: string) {
    await this.request(`/v3/config/paths/delete/${encodeURIComponent(path)}`, { method: 'DELETE' });
  }
  public playback(path: string, transport: 'WEBRTC' | 'HLS') {
    return transport === 'HLS'
      ? `${this.config.MEDIA_GATEWAY_PUBLIC_HLS_URL}/${path}/index.m3u8`
      : `${this.config.MEDIA_GATEWAY_PUBLIC_WEBRTC_URL}/${path}/whep`;
  }
}
