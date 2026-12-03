
import { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useEvent } from 'expo';
import {
  useVideoPlayer,
  VideoView,
  type VideoSource,
} from 'expo-video';
import { Ionicons } from '@expo/vector-icons';
import { ApiClientError } from '@/services/api-client';
import {
  streamSessions,
  type ManagedStreamSnapshot,
} from '@/services/streaming';
import { useAppState } from '@/store/app-store';
import { radii } from '@/theme/tokens';
import { AppButton } from './ui';
import type { Camera } from '@/types/domain';

type PlayerUiState =
  | 'IDLE'
  | 'CONNECTING'
  | 'BUFFERING'
  | 'LIVE'
  | 'RECONNECTING'
  | 'OFFLINE'
  | 'ERROR'
  | 'ACCESS_DENIED'
  | 'STOPPED';

const initial = (
  cameraId: string,
): ManagedStreamSnapshot => ({
  cameraId,
  enabled: false,
  state: 'IDLE',
  descriptor: null,
  message: null,
});

export function SecureCameraPlayer({
  camera,
}: {
  camera: Camera;
}) {
  const { colors } = useAppState();
  const view = useRef<VideoView>(null);

  const [managed, setManaged] = useState(
    () =>
      streamSessions.snapshot(camera.id) ??
      initial(camera.id),
  );

  const [ui, setUi] = useState<PlayerUiState>(
    managed.enabled ? 'CONNECTING' : 'IDLE',
  );

  const [message, setMessage] = useState<string | null>(
    null,
  );

  const [muted, setMuted] = useState(true);

  const loadedSession = useRef<string | null>(null);

  const detachManager = useRef<(() => void) | null>(
    null,
  );

  const player = useVideoPlayer(null, (instance) => {
    instance.loop = true;
    instance.muted = true;
  });

  const status = useEvent(player, 'statusChange', {
    status: player.status,
    error: undefined,
  });

  const playing = useEvent(player, 'playingChange', {
    isPlaying: false,
  });

  const descriptor = managed.descriptor;

  // Persistent streaming session lifecycle

  useEffect(() => {
    detachManager.current = streamSessions.attach(
      camera.id,
      setManaged,
    );

    const subscription = AppState.addEventListener(
      'change',
      (next) => {
        if (next === 'active') {
          if (!detachManager.current) {
            detachManager.current =
              streamSessions.attach(
                camera.id,
                setManaged,
              );
          }

          if (
            streamSessions.snapshot(camera.id).enabled
          ) {
            void streamSessions
              .start(camera.id)
              .then(() => player.play())
              .catch(() => undefined);
          }
        } else {
          player.pause();
          detachManager.current?.();
          detachManager.current = null;
        }
      },
    );

    return () => {
      subscription.remove();
      detachManager.current?.();
      detachManager.current = null;
      player.pause();
    };
  }, [camera.id, player]);

  // Authenticated video source

  useEffect(() => {
    if (
      !descriptor?.endpoint ||
      !descriptor.authorization?.token
    ) {
      return;
    }

    const identity =
      `${descriptor.sessionId}:` +
      descriptor.authorization.token;

    if (loadedSession.current === identity) return;

    loadedSession.current = identity;

    setUi(
      managed.state === 'RECONNECTING'
        ? 'RECONNECTING'
        : 'BUFFERING',
    );

    const source: VideoSource = {
      uri: descriptor.endpoint,
      contentType: 'hls',
      headers: {
        Authorization:
          `Bearer ${descriptor.authorization.token}`,
      },
    };

    void player
      .replaceAsync(source)
      .then(() => player.play())
      .catch((error) => {
        setMessage(
          error instanceof Error
            ? error.message
            : 'Video source could not be loaded.',
        );

        void streamSessions.reconnect(
          camera.id,
          error,
        );
      });
  }, [
    camera.id,
    descriptor,
    managed.state,
    player,
  ]);

  // Managed session status

  useEffect(() => {
    if (managed.state === 'CONNECTING') {
      setUi('CONNECTING');
    } else if (managed.state === 'RECONNECTING') {
      setUi('RECONNECTING');
    } else if (managed.state === 'ACCESS_DENIED') {
      setUi('ACCESS_DENIED');
    } else if (managed.state === 'ERROR') {
      setUi('ERROR');
    } else if (managed.state === 'STOPPED') {
      setUi('STOPPED');
    }

    setMessage(managed.message);
  }, [managed]);

  // Native video player status

  useEffect(() => {
    if (status.status === 'error') {
      setUi('RECONNECTING');

      setMessage(
        status.error?.message ??
          'Playback was interrupted.',
      );

      void streamSessions.reconnect(
        camera.id,
        status.error,
      );
    } else if (
      status.status === 'loading' &&
      managed.enabled
    ) {
      setUi(
        playing.isPlaying
          ? 'RECONNECTING'
          : 'BUFFERING',
      );
    }
  }, [
    camera.id,
    managed.enabled,
    playing.isPlaying,
    status,
  ]);

  useEffect(() => {
    if (playing.isPlaying) {
      setUi('LIVE');
      setMessage(null);
    }
  }, [playing.isPlaying]);

  // Existing playback actions

  const start = async () => {
    setUi('CONNECTING');
    setMessage(null);

    try {
      await streamSessions.start(camera.id);
    } catch (error) {
      setUi(
        error instanceof ApiClientError &&
          [401, 403].includes(error.status)
          ? 'ACCESS_DENIED'
          : 'ERROR',
      );

      setMessage(
        error instanceof Error
          ? error.message
          : 'Playback could not start.',
      );
    }
  };

  const stop = async () => {
    player.pause();
    loadedSession.current = null;

    await player.replaceAsync(null);
    await streamSessions.stop(camera.id);

    setUi('STOPPED');
  };

  const toggleMute = () => {
    player.muted = !muted;
    setMuted(!muted);
  };

  const active = Boolean(descriptor);

  const live =
    ui === 'LIVE' && playing.isPlaying;

  const audioSupported =
    camera.capabilities.audioInput?.state ===
    'SUPPORTED';

  const label: Record<PlayerUiState, string> = {
    IDLE: 'Ready for secure live view',
    CONNECTING: 'Authenticating stream',
    BUFFERING: 'Buffering video',
    LIVE: 'Live',
    RECONNECTING: 'Reconnecting',
    OFFLINE: 'Camera offline',
    ERROR: 'Playback error',
    ACCESS_DENIED: 'Access denied',
    STOPPED: 'Live view stopped',
  };

  const badgeLabel: Record<PlayerUiState, string> = {
    IDLE: 'READY',
    CONNECTING: 'CONNECTING',
    BUFFERING: 'BUFFERING',
    LIVE: 'LIVE',
    RECONNECTING: 'RECONNECTING',
    OFFLINE: 'OFFLINE',
    ERROR: 'ERROR',
    ACCESS_DENIED: 'ACCESS DENIED',
    STOPPED: 'STOPPED',
  };

  return (
    <View style={s.playerWrapper}>

      {/* Video player container */}

      <View
        style={[
          s.shell,
          {
            backgroundColor: colors.player,
            borderColor: colors.border,
          },
        ]}
      >
        {active ? (
          <VideoView
            ref={view}
            style={StyleSheet.absoluteFill}
            player={player}
            nativeControls={false}
            contentFit="contain"
            fullscreenOptions={{ enable: true }}
          />
        ) : null}

        {/* Connecting, stopped and error states */}

        {!live ? (
          <View
            style={s.center}
            pointerEvents="box-none"
          >
            <Ionicons
              name={
                ui === 'ERROR' || ui === 'OFFLINE'
                  ? 'cloud-offline'
                  : ui === 'ACCESS_DENIED'
                    ? 'lock-closed'
                    : 'videocam'
              }
              size={28}
              color={
                ui === 'RECONNECTING'
                  ? colors.warning
                  : ui === 'ERROR' ||
                      ui === 'ACCESS_DENIED'
                    ? colors.danger
                    : colors.primary
              }
            />

            <Text style={s.title}>
              {camera.status === 'OFFLINE'
                ? 'Camera offline'
                : label[ui]}
            </Text>

            <Text style={s.message}>
              {message ??
                (managed.enabled
                  ? 'Your authorized live session will resume automatically.'
                  : 'Start a secure live camera session.')}
            </Text>

            {!managed.enabled &&
            camera.status !== 'OFFLINE' ? (
              <AppButton
                label="Start Live"
                onPress={() => void start()}
              />
            ) : null}

            {managed.enabled &&
            ['ERROR', 'OFFLINE'].includes(ui) ? (
              <AppButton
                label="Reconnect"
                variant="secondary"
                onPress={() =>
                  void streamSessions.reconnect(
                    camera.id,
                  )
                }
              />
            ) : null}
          </View>
        ) : null}

        {/* Compact status badge */}

        <View
          style={s.top}
          pointerEvents="none"
        >
          <View
            style={[
              s.livePill,
              {
                backgroundColor: live
                  ? '#C62828'
                  : ui === 'RECONNECTING'
                    ? colors.warning
                    : colors.overlay,
              },
            ]}
          >
            <View
              style={[
                s.dot,
                {
                  backgroundColor: live
                    ? '#FFFFFF'
                    : colors.textMuted,
                },
              ]}
            />

            <Text style={s.pillText}>
              {live
                ? 'LIVE'
                : camera.status === 'OFFLINE'
                  ? 'OFFLINE'
                  : ui === 'LIVE'
                    ? 'BUFFERING'
                    : badgeLabel[ui]}
            </Text>
          </View>
        </View>

        {/* Fullscreen button */}

        {active ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Fullscreen"
            onPress={() =>
              void view.current?.enterFullscreen()
            }
            style={({ pressed }) => [
              s.fullscreenButton,
              pressed && s.pressed,
            ]}
          >
            <Ionicons
              name="expand"
              size={20}
              color="#FFFFFF"
            />
          </Pressable>
        ) : null}
      </View>

      {/* Playback controls outside video */}

      {active ? (
        <View style={s.controls}>

          {audioSupported ? (
            <PlayerButton
              icon={
                muted
                  ? 'volume-mute'
                  : 'volume-high'
              }
              label={muted ? 'Unmute' : 'Mute'}
              onPress={toggleMute}
            />
          ) : null}

          <PlayerButton
            icon="refresh"
            label="Reconnect"
            warning
            onPress={() =>
              void streamSessions.reconnect(
                camera.id,
              )
            }
          />

          <PlayerButton
            icon="stop-circle"
            label="Stop Live"
            danger
            onPress={() => void stop()}
          />

        </View>
      ) : null}

      {/* Secure streaming indicator */}

      <View style={s.securityRow}>
        <Ionicons
          name="shield-checkmark-outline"
          size={14}
          color={colors.textMuted}
        />

        <Text
          style={[
            s.securityText,
            { color: colors.textMuted },
          ]}
        >
          Secure authenticated streaming
        </Text>
      </View>

    </View>
  );
}

// Compact reusable playback button

function PlayerButton({
  icon,
  label,
  onPress,
  danger = false,
  warning = false,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  danger?: boolean;
  warning?: boolean;
}) {
  const { colors } = useAppState();

  const foreground = danger
    ? colors.danger
    : warning
      ? colors.warning
      : colors.text;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        s.control,
        {
          backgroundColor: colors.player,
          borderColor: colors.border,
        },
        danger && s.danger,
        pressed && s.pressed,
      ]}
    >
      <Ionicons
        name={icon}
        size={18}
        color={foreground}
      />

      <Text
        numberOfLines={1}
        style={[
          s.controlText,
          { color: foreground },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

// Responsive player UI styles

const s = StyleSheet.create({
  playerWrapper: {
    width: '100%',
    gap: 10,
  },

  shell: {
    width: '100%',
    aspectRatio: 16 / 9,
    maxHeight: 520,
    borderRadius: radii.md,
    overflow: 'hidden',
    borderWidth: 1,
  },

  center: {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  paddingHorizontal: 14,
  paddingTop: 24,
  paddingBottom: 8,
  backgroundColor: 'rgba(2,6,12,0.74)',
},

  title: {
    color: '#F5F9FF',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },

  message: {
    color: '#A9B8C9',
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
    maxWidth: 320,
  },

  top: {
    position: 'absolute',
    left: 10,
    right: 10,
    top: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },

  livePill: {
    minHeight: 24,
    paddingHorizontal: 8,
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },

  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },

  pillText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },

  fullscreenButton: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: 'rgba(13,17,23,0.85)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  controls: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },

  control: {
    flex: 1,
    minWidth: 90,
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },

  danger: {
    backgroundColor: 'rgba(198,40,40,0.10)',
    borderColor: 'rgba(198,40,40,0.35)',
  },

  controlText: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },

  pressed: {
    opacity: 0.7,
  },

  securityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 2,
  },

  securityText: {
    fontSize: 11,
    fontWeight: '500',
  },
});
