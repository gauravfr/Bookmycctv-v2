import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useEvent } from 'expo';
import { useVideoPlayer, VideoView, type VideoSource } from 'expo-video';
import { Ionicons } from '@expo/vector-icons';
import { ApiClientError } from '@/services/api-client';
import { streamSessions, type ManagedStreamSnapshot } from '@/services/streaming';
import { useAppState } from '@/store/app-store';
import { radii, spacing, typography } from '@/theme/tokens';
import { AppButton } from './ui';
import type { Camera } from '@/types/domain';

type PlayerUiState = 'IDLE' | 'CONNECTING' | 'BUFFERING' | 'LIVE' | 'RECONNECTING' | 'OFFLINE' | 'ERROR' | 'ACCESS_DENIED' | 'STOPPED';
const initial = (cameraId: string): ManagedStreamSnapshot => ({ cameraId, enabled: false, state: 'IDLE', descriptor: null, message: null });

export function SecureCameraPlayer({ camera }: { camera: Camera }) {
  const { colors } = useAppState();
  const view = useRef<VideoView>(null);
  const [managed, setManaged] = useState(() => streamSessions.snapshot(camera.id) ?? initial(camera.id));
  const [ui, setUi] = useState<PlayerUiState>(managed.enabled ? 'CONNECTING' : 'IDLE');
  const [message, setMessage] = useState<string | null>(null);
  const [muted, setMuted] = useState(true);
  const loadedSession = useRef<string | null>(null);
  const detachManager = useRef<(() => void) | null>(null);
  const player = useVideoPlayer(null, (instance) => { instance.loop = true; instance.muted = true; });
  const status = useEvent(player, 'statusChange', { status: player.status, error: undefined });
  const playing = useEvent(player, 'playingChange', { isPlaying: false });
  const descriptor = managed.descriptor;

  useEffect(() => {
    detachManager.current = streamSessions.attach(camera.id, setManaged);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        if (!detachManager.current) detachManager.current = streamSessions.attach(camera.id, setManaged);
        if (streamSessions.snapshot(camera.id).enabled) {
          void streamSessions.start(camera.id).then(() => player.play()).catch(() => undefined);
        }
      } else {
        player.pause();
        detachManager.current?.();
        detachManager.current = null;
      }
    });
    return () => {
      subscription.remove();
      detachManager.current?.();
      detachManager.current = null;
      player.pause();
    };
  }, [camera.id, player]);
  useEffect(() => {
    if (!descriptor?.endpoint || !descriptor.authorization?.token) return;
    const identity = `${descriptor.sessionId}:${descriptor.authorization.token}`;
    if (loadedSession.current === identity) return;
    loadedSession.current = identity;
    setUi(managed.state === 'RECONNECTING' ? 'RECONNECTING' : 'BUFFERING');
    const source: VideoSource = { uri: descriptor.endpoint, contentType: 'hls', headers: { Authorization: `Bearer ${descriptor.authorization.token}` } };
    void player.replaceAsync(source).then(() => player.play()).catch((error) => {
      setMessage(error instanceof Error ? error.message : 'Video source could not be loaded.');
      void streamSessions.reconnect(camera.id, error);
    });
  }, [camera.id, descriptor, managed.state, player]);
  useEffect(() => {
    if (managed.state === 'CONNECTING') setUi('CONNECTING');
    else if (managed.state === 'RECONNECTING') setUi('RECONNECTING');
    else if (managed.state === 'ACCESS_DENIED') setUi('ACCESS_DENIED');
    else if (managed.state === 'ERROR') setUi('ERROR');
    else if (managed.state === 'STOPPED') setUi('STOPPED');
    setMessage(managed.message);
  }, [managed]);
  useEffect(() => {
    if (status.status === 'error') {
      setUi('RECONNECTING');
      setMessage(status.error?.message ?? 'Playback was interrupted.');
      void streamSessions.reconnect(camera.id, status.error);
    } else if (status.status === 'loading' && managed.enabled) setUi(playing.isPlaying ? 'RECONNECTING' : 'BUFFERING');
  }, [camera.id, managed.enabled, playing.isPlaying, status]);
  useEffect(() => { if (playing.isPlaying) { setUi('LIVE'); setMessage(null); } }, [playing.isPlaying]);
  const start = async () => {
    setUi('CONNECTING'); setMessage(null);
    try { await streamSessions.start(camera.id); }
    catch (error) {
      setUi(error instanceof ApiClientError && [401, 403].includes(error.status) ? 'ACCESS_DENIED' : 'ERROR');
      setMessage(error instanceof Error ? error.message : 'Playback could not start.');
    }
  };
  const stop = async () => { player.pause(); loadedSession.current = null; await player.replaceAsync(null); await streamSessions.stop(camera.id); setUi('STOPPED'); };
  const toggleMute = () => { player.muted = !muted; setMuted(!muted); };
  const active = Boolean(descriptor);
  const live = ui === 'LIVE' && playing.isPlaying;
  const label: Record<PlayerUiState, string> = {
    IDLE: 'Ready for secure live view', CONNECTING: 'Authenticating stream', BUFFERING: 'Buffering video', LIVE: 'Live',
    RECONNECTING: 'Reconnecting', OFFLINE: 'Camera offline', ERROR: 'Playback error', ACCESS_DENIED: 'Access denied', STOPPED: 'Live view stopped',
  };
  return (
    <View style={[s.shell, { backgroundColor: colors.player, borderColor: colors.border }]}>
      {active ? <VideoView ref={view} style={StyleSheet.absoluteFill} player={player} nativeControls={false} contentFit="contain" fullscreenOptions={{ enable: true }} /> : null}
      {!live ? (
        <View style={s.center} pointerEvents="box-none">
          <Ionicons name={ui === 'ERROR' || ui === 'OFFLINE' ? 'cloud-offline' : ui === 'ACCESS_DENIED' ? 'lock-closed' : 'videocam'} size={38} color={ui === 'RECONNECTING' ? colors.warning : ui === 'ERROR' || ui === 'ACCESS_DENIED' ? colors.danger : colors.primary} />
          <Text style={s.title}>{camera.status === 'OFFLINE' ? 'Camera offline' : label[ui]}</Text>
          <Text style={s.message}>{message ?? (managed.enabled ? 'Your authorized live session will resume automatically.' : 'Start an authenticated HLS session. Camera credentials remain on the server.')}</Text>
          {!managed.enabled && camera.status !== 'OFFLINE' ? <AppButton label="Start Live" onPress={() => void start()} /> : null}
          {managed.enabled && ['ERROR', 'OFFLINE'].includes(ui) ? <AppButton label="Reconnect" variant="secondary" onPress={() => void streamSessions.reconnect(camera.id)} /> : null}
        </View>
      ) : null}
      <View style={s.top} pointerEvents="none">
        <View style={[s.livePill, { backgroundColor: live ? '#C62828' : ui === 'RECONNECTING' ? colors.warning : colors.overlay }]}>
          <View style={[s.dot, { backgroundColor: live ? '#fff' : colors.textMuted }]} />
          <Text style={s.pillText}>{live ? 'LIVE' : label[ui].toUpperCase()}</Text>
        </View>
        <Text numberOfLines={1} style={s.cameraName}>{camera.displayName}</Text>
      </View>
      {active ? (
        <View style={s.controls}>
          {camera.capabilities.audioInput?.state === 'SUPPORTED' ? (
            <PlayerButton icon={muted ? 'volume-mute' : 'volume-high'} label={muted ? 'Unmute' : 'Mute'} onPress={toggleMute} />
          ) : null}
          <PlayerButton icon="refresh" label="Reconnect" onPress={() => void streamSessions.reconnect(camera.id)} />
          <PlayerButton icon="expand" label="Fullscreen" onPress={() => void view.current?.enterFullscreen()} />
          <PlayerButton icon="stop-circle" label="Stop Live" danger onPress={() => void stop()} />
        </View>
      ) : null}
    </View>
  );
}
function PlayerButton({ icon, label, onPress, danger = false }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; danger?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[s.control, danger && s.danger]}><Ionicons name={icon} size={20} color="#fff" /><Text style={s.controlText}>{label}</Text></Pressable>;
}
const s = StyleSheet.create({
  shell: { width: '100%', aspectRatio: 16 / 9, minHeight: 180, maxHeight: 520, borderRadius: radii.md, overflow: 'hidden', borderWidth: 1 },
  center: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.lg, backgroundColor: 'rgba(2,6,12,0.74)' },
  title: { color: '#F5F9FF', fontSize: typography.heading, fontWeight: '800', textAlign: 'center' },
  message: { color: '#A9B8C9', fontSize: typography.label, lineHeight: 18, textAlign: 'center', maxWidth: 380 },
  top: { position: 'absolute', left: spacing.sm, right: spacing.sm, top: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  livePill: { minHeight: 28, paddingHorizontal: 9, borderRadius: radii.pill, flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3 }, pillText: { color: '#fff', fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  cameraName: { color: '#fff', fontSize: typography.label, fontWeight: '700', flex: 1, textShadowColor: '#000', textShadowRadius: 4 },
  controls: { position: 'absolute', left: spacing.sm, right: spacing.sm, bottom: spacing.sm, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.xs },
  control: { minHeight: 44, minWidth: 48, paddingHorizontal: spacing.sm, borderRadius: radii.sm, backgroundColor: 'rgba(13,17,23,0.82)', alignItems: 'center', justifyContent: 'center', gap: 2 },
  danger: { backgroundColor: 'rgba(198,40,40,0.92)' }, controlText: { color: '#fff', fontSize: 9, fontWeight: '700' },
});
