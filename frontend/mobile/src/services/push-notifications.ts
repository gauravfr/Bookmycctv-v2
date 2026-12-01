import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { NotificationResponse } from 'expo-notifications';
import { api } from './bookmycctv-api';
import { notificationRoute } from './notification-routing';

const PUSH_TOKEN_ID_KEY = 'bookmycctv.push-token-id.v1';
const DEVICE_ID_KEY = 'bookmycctv.device-id.v1';
export const EXPO_GO_PUSH_MESSAGE =
  'Push notifications are unavailable in Expo Go. This feature will be available in the configured Android application.';

export const isExpoGo = () =>
  Constants.appOwnership === 'expo' || Constants.executionEnvironment === 'storeClient';
const importNotifications = () => import('expo-notifications');
type NotificationsModule = Awaited<ReturnType<typeof importNotifications>>;
let notificationsPromise: Promise<NotificationsModule> | null = null;
let notificationHandlerConfigured = false;
let channelPromise: Promise<void> | null = null;
let registrationPromise: Promise<Awaited<ReturnType<typeof api.registerPushToken>> | null> | null =
  null;

const loadNotifications = async (): Promise<NotificationsModule | null> => {
  if (isExpoGo()) return null;
  notificationsPromise ??= importNotifications();
  const Notifications = await notificationsPromise;
  if (!notificationHandlerConfigured) {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });
    notificationHandlerConfigured = true;
  }
  return Notifications;
};

const deviceId = async () => {
  const saved = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (saved) return saved;
  const created = `${Platform.OS}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  await SecureStore.setItemAsync(DEVICE_ID_KEY, created, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  return created;
};

const projectId = () =>
  Constants.easConfig?.projectId ??
  (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId;

const configureAndroidChannel = async (Notifications: NotificationsModule) => {
  if (Platform.OS !== 'android') return;
  channelPromise ??= Notifications.setNotificationChannelAsync('security-alerts', {
    name: 'Security alerts',
    description: 'High-priority BookMyCCTV camera security events',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 150, 250],
    lightColor: '#E53935',
    sound: 'default',
  }).then(() => undefined);
  try {
    await channelPromise;
  } catch (error) {
    channelPromise = null;
    throw error;
  }
};

export const pushNotifications = {
  async register() {
    if (isExpoGo()) return null;
    if (registrationPromise) return registrationPromise;
    registrationPromise = (async () => {
      const [Notifications, Device] = await Promise.all([
        loadNotifications(),
        import('expo-device'),
      ]);
      if (!Notifications) return null;
      if (!Device.isDevice)
        throw new Error('Remote push notifications require a physical Android or iOS device.');
      if (Platform.OS !== 'android' && Platform.OS !== 'ios')
        throw new Error('Remote push notifications are supported only on Android and iOS.');
      await configureAndroidChannel(Notifications);
      let permission = await Notifications.getPermissionsAsync();
      if (permission.status !== 'granted')
        permission = await Notifications.requestPermissionsAsync();
      if (permission.status !== 'granted')
        throw new Error('Notification permission was not granted on this device.');
      const easProjectId = projectId();
      if (!easProjectId)
        throw new Error('Expo EAS projectId is missing from the mobile application configuration.');
      const expoToken = (await Notifications.getExpoPushTokenAsync({ projectId: easProjectId }))
        .data;
      const registered = await api.registerPushToken({
        token: expoToken,
        deviceId: await deviceId(),
        platform: Platform.OS === 'android' ? 'ANDROID' : 'IOS',
      });
      await SecureStore.setItemAsync(PUSH_TOKEN_ID_KEY, registered.id, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      return registered;
    })();
    try {
      return await registrationPromise;
    } finally {
      registrationPromise = null;
    }
  },
  async subscribe(onRoute: (route: `/alerts/${string}`) => void) {
    if (isExpoGo()) return () => undefined;
    const Notifications = await loadNotifications();
    if (!Notifications) return () => undefined;
    await configureAndroidChannel(Notifications);
    const handle = (response: NotificationResponse) => {
      const route = notificationRoute(response.notification.request.content.data);
      if (route) onRoute(route);
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(handle);
    const tokenSubscription = Notifications.addPushTokenListener(() => {
      void pushNotifications.register().catch(() => undefined);
    });
    const initial = await Notifications.getLastNotificationResponseAsync();
    if (initial) {
      handle(initial);
      await Notifications.clearLastNotificationResponseAsync();
    }
    return () => {
      subscription.remove();
      tokenSubscription.remove();
    };
  },
  async revoke() {
    const id = await SecureStore.getItemAsync(PUSH_TOKEN_ID_KEY);
    if (!id) return;
    await api.revokePushToken(id);
    await SecureStore.deleteItemAsync(PUSH_TOKEN_ID_KEY);
  },
};
