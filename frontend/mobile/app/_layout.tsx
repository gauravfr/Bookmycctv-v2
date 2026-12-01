import { Stack, useRouter, type Href } from 'expo-router';
import { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider, useAppState } from '@/store/app-store';
import { pushNotifications } from '@/services/push-notifications';
function RootNavigator() {
  const { colors, sessionStatus } = useAppState();
  const router = useRouter();
  useEffect(() => {
    if (sessionStatus !== 'authenticated') return;
    let dispose: (() => void) | undefined;
    let active = true;
    void pushNotifications
      .subscribe((route) => router.push(route as Href))
      .then((cleanup) => {
        if (active) dispose = cleanup;
        else cleanup();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      dispose?.();
    };
  }, [router, sessionStatus]);
  return (
    <>
      <StatusBar style={colors.background === '#07111F' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.background },
          animation: 'fade_from_bottom',
        }}
      />
    </>
  );
}
export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <AppProvider>
        <RootNavigator />
      </AppProvider>
    </SafeAreaProvider>
  );
}
