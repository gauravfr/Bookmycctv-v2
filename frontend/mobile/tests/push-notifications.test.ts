import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  constants: {
    appOwnership: 'expo' as 'expo' | 'standalone',
    executionEnvironment: 'storeClient' as 'storeClient' | 'standalone',
    easConfig: { projectId: 'project-id' },
    expoConfig: undefined,
  },
  setChannel: vi.fn(async () => null),
  getPermissions: vi.fn(async () => ({ status: 'granted' })),
  getToken: vi.fn(async () => ({ data: 'ExponentPushToken[test]' })),
  registerToken: vi.fn(async () => ({ id: 'token-id' })),
  notificationsLoaded: 0,
}));

vi.mock('expo-constants', () => ({ default: mocks.constants }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-notifications', () => {
  mocks.notificationsLoaded += 1;
  return {
    AndroidImportance: { HIGH: 4 },
    setNotificationHandler: vi.fn(),
    setNotificationChannelAsync: mocks.setChannel,
    getPermissionsAsync: mocks.getPermissions,
    requestPermissionsAsync: mocks.getPermissions,
    getExpoPushTokenAsync: mocks.getToken,
    addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
    addPushTokenListener: vi.fn(() => ({ remove: vi.fn() })),
    getLastNotificationResponseAsync: vi.fn(async () => null),
    clearLastNotificationResponseAsync: vi.fn(async () => undefined),
  };
});
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
}));
vi.mock('../src/services/bookmycctv-api', () => ({
  api: {
    registerPushToken: mocks.registerToken,
    revokePushToken: vi.fn(async () => undefined),
  },
}));

describe('push notification runtime guard', () => {
  beforeEach(() => {
    mocks.constants.appOwnership = 'expo';
    mocks.constants.executionEnvironment = 'storeClient';
    mocks.notificationsLoaded = 0;
    vi.clearAllMocks();
  });

  it('skips native channel and listener initialization in Expo Go', async () => {
    const { pushNotifications } = await import('../src/services/push-notifications');
    const cleanup = await pushNotifications.subscribe(() => undefined);
    cleanup();
    expect(mocks.setChannel).not.toHaveBeenCalled();
    expect(mocks.notificationsLoaded).toBe(0);
    await expect(pushNotifications.register()).resolves.toBeNull();
    expect(mocks.getToken).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent registration in a native runtime', async () => {
    mocks.constants.appOwnership = 'standalone';
    mocks.constants.executionEnvironment = 'standalone';
    const { pushNotifications } = await import('../src/services/push-notifications');
    await Promise.all([pushNotifications.register(), pushNotifications.register()]);
    expect(mocks.setChannel).toHaveBeenCalledTimes(1);
    expect(mocks.getToken).toHaveBeenCalledTimes(1);
    expect(mocks.registerToken).toHaveBeenCalledTimes(1);
  });
});
