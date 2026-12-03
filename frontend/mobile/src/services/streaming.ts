import { ApiClientError } from './api-client';
import { api } from './bookmycctv-api';
import type { StreamDescriptor } from '@/types/domain';

export type ManagedStreamState = 'IDLE' | 'CONNECTING' | 'READY' | 'RECONNECTING' | 'STOPPED' | 'ACCESS_DENIED' | 'ERROR';
export interface ManagedStreamSnapshot { cameraId: string; enabled: boolean; state: ManagedStreamState; descriptor: StreamDescriptor | null; message: string | null; }
type Listener = (snapshot: ManagedStreamSnapshot) => void;
type Entry = ManagedStreamSnapshot & { listeners: Set<Listener>; users: number; generation: number; operation?: Promise<StreamDescriptor>; refreshTimer?: ReturnType<typeof setTimeout>; idleTimer?: ReturnType<typeof setTimeout> };
export const STREAM_IDLE_GRACE_MS = 120_000;
const REFRESH_EARLY_MS = 30_000;
const valid = (stream: StreamDescriptor | null) => Boolean(stream?.status === 'READY' && stream.endpoint && stream.authorization?.token && new Date(stream.expiresAt).getTime() > Date.now() + REFRESH_EARLY_MS);

export class StreamSessionManager {
  private readonly entries = new Map<string, Entry>();
  public constructor(private readonly idleGraceMs = STREAM_IDLE_GRACE_MS) {}
  private entry(cameraId: string): Entry {
    let entry = this.entries.get(cameraId);
    if (!entry) {
      entry = { cameraId, enabled: false, state: 'IDLE', descriptor: null, message: null, listeners: new Set(), users: 0, generation: 0 };
      this.entries.set(cameraId, entry);
    }
    return entry;
  }
  public snapshot(cameraId: string): ManagedStreamSnapshot {
    const e = this.entry(cameraId);
    return { cameraId, enabled: e.enabled, state: e.state, descriptor: e.descriptor, message: e.message };
  }
  private emit(e: Entry) { const value = this.snapshot(e.cameraId); e.listeners.forEach((listener) => listener(value)); }
  public attach(cameraId: string, listener: Listener) {
    const e = this.entry(cameraId);
    e.users += 1; e.listeners.add(listener);
    if (e.idleTimer) clearTimeout(e.idleTimer);
    e.idleTimer = undefined;
    listener(this.snapshot(cameraId));
    if (e.enabled) void this.ensure(cameraId).catch(() => undefined);
    return () => {
      e.listeners.delete(listener); e.users = Math.max(0, e.users - 1);
      if (!e.users) e.idleTimer = setTimeout(() => void this.release(e), this.idleGraceMs);
    };
  }
  public async start(cameraId: string) { const e = this.entry(cameraId); e.enabled = true; return this.ensure(cameraId); }
  private async ensure(cameraId: string): Promise<StreamDescriptor> {
    const e = this.entry(cameraId);
    if (valid(e.descriptor)) return e.descriptor!;
    if (e.operation) return e.operation;
    const generation = ++e.generation;
    e.state = e.descriptor ? 'RECONNECTING' : 'CONNECTING'; e.message = null; this.emit(e);
    e.operation = this.create(e, generation)
      .catch((error) => {
        if (generation === e.generation) {
          e.state = error instanceof ApiClientError && [401, 403, 404].includes(error.status) ? 'ACCESS_DENIED' : 'ERROR';
          e.message = error instanceof Error ? error.message : 'Live video could not start.';
          this.emit(e);
        }
        throw error;
      })
      .finally(() => { e.operation = undefined; });
    return e.operation;
  }
  private async create(e: Entry, generation: number) {
    if (e.descriptor) await api.revokeStream(e.descriptor.sessionId).catch(() => undefined);
    const stream = await api.createStream(e.cameraId, 'HLS');
    if (stream.status !== 'READY' || !stream.endpoint || !stream.authorization?.token) {
      await api.revokeStream(stream.sessionId).catch(() => undefined);
      throw new Error(stream.diagnosticCode ?? 'Playable HLS endpoint is unavailable');
    }
    if (generation !== e.generation || !e.enabled) { await api.revokeStream(stream.sessionId).catch(() => undefined); throw new Error('Stream start was cancelled'); }
    e.descriptor = stream; e.state = 'READY'; e.message = null; this.scheduleRefresh(e); this.emit(e); return stream;
  }
  private scheduleRefresh(e: Entry) {
    if (e.refreshTimer) clearTimeout(e.refreshTimer);
    if (!e.descriptor || !e.enabled) return;
    const delay = Math.max(1_000, new Date(e.descriptor.expiresAt).getTime() - Date.now() - REFRESH_EARLY_MS);
    const generation = e.generation;
    e.refreshTimer = setTimeout(() => void this.refresh(e, generation), delay);
  }
  private async refresh(e: Entry, generation: number) {
    if (!e.descriptor || generation !== e.generation || !e.enabled) return;
    try {
      const stream = await api.refreshStream(e.descriptor.sessionId);
      if (generation !== e.generation || !e.enabled) return;
      if (stream.status !== 'READY' || !stream.endpoint || !stream.authorization?.token) throw new Error('Stream authorization could not be refreshed');
      e.descriptor = stream; e.state = 'READY'; this.scheduleRefresh(e); this.emit(e);
    } catch (error) { await this.reconnect(e.cameraId, error); }
  }
  public async reconnect(cameraId: string, initial?: unknown) {
    const e = this.entry(cameraId);
    if (!e.enabled) return;
    if (initial instanceof ApiClientError && [401, 403, 404].includes(initial.status)) { e.state = 'ACCESS_DENIED'; e.message = initial.message; this.emit(e); return; }
    const generation = ++e.generation;
    e.state = 'RECONNECTING'; e.message = initial instanceof Error ? initial.message : 'Reconnecting to live video…'; this.emit(e);
    let cause = initial;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const retryAfter = cause instanceof ApiClientError ? Number((cause.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds ?? 0) * 1000 : 0;
      await new Promise((resolve) => setTimeout(resolve, Math.max(retryAfter, Math.min(16_000, 1_000 * 2 ** attempt))));
      if (!e.enabled || generation !== e.generation) return;
      try { e.operation = this.create(e, generation); await e.operation; return; }
      catch (error) { cause = error; }
      finally { e.operation = undefined; }
    }
    e.state = 'ERROR'; e.message = cause instanceof Error ? cause.message : 'Live video could not reconnect.'; this.emit(e);
  }
  private async release(e: Entry) {
    if (e.users || !e.descriptor) return;
    const descriptor = e.descriptor; e.descriptor = null; e.generation += 1;
    if (e.refreshTimer) clearTimeout(e.refreshTimer);
    e.refreshTimer = undefined; e.state = e.enabled ? 'IDLE' : 'STOPPED'; this.emit(e);
    await api.revokeStream(descriptor.sessionId).catch(() => undefined);
  }
  public async stop(cameraId: string) {
    const e = this.entry(cameraId); e.enabled = false; e.generation += 1;
    if (e.refreshTimer) clearTimeout(e.refreshTimer); if (e.idleTimer) clearTimeout(e.idleTimer);
    const descriptor = e.descriptor; e.descriptor = null; e.state = 'STOPPED'; e.message = null; this.emit(e);
    if (descriptor) await api.revokeStream(descriptor.sessionId).catch(() => undefined);
  }
  public async stopAll() { await Promise.all([...this.entries.keys()].map((id) => this.stop(id))); this.entries.clear(); }
}

export const streamSessions = new StreamSessionManager();

/** Backward-compatible imperative facade; UI code uses the shared manager directly. */
export class StreamController {
  private cameraId: string | null = null;
  public async start(cameraId: string) { this.cameraId = cameraId; return streamSessions.start(cameraId); }
  public current() { return this.cameraId ? streamSessions.snapshot(this.cameraId).descriptor : null; }
  public async refresh() {
    if (!this.cameraId) throw new Error('No active stream session');
    await streamSessions.reconnect(this.cameraId);
    const descriptor = this.current();
    if (!descriptor) throw new Error('Stream authorization could not be refreshed');
    return descriptor;
  }
  public async stop() { if (this.cameraId) await streamSessions.stop(this.cameraId); this.cameraId = null; }
}
