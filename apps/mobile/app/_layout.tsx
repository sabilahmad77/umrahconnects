import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import 'react-native-url-polyfill/auto';
import {
  useFonts,
  Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold,
} from '@expo-google-fonts/manrope';
import {
  Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold,
} from '@expo-google-fonts/inter';
import { IBMPlexSansArabic_400Regular } from '@expo-google-fonts/ibm-plex-sans-arabic';
import { onSignOut, useAuthStore } from '@/lib/auth-store';
import { apiConfig } from '@/lib/config';
import { colors, font, fontSize, spacing } from '@/lib/theme';
import { statusBarStyle } from '@/lib/pure/status-bar';
import { StaleNotice } from '@/components/StaleNotice';
import { RepeatNotice } from '@/components/RepeatNotice';
import { SignInAgain } from '@/components/SignInAgain';
import { AcceptTerms } from '@/components/AcceptTerms';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Text } from '@/components/Type';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A 401/403 will not succeed on retry; one retry covers a flaky network.
      retry: (failureCount, error: any) => {
        const status = error?.response?.status;
        if (status === 401 || status === 403 || status === 404) return false;
        return failureCount < 1;
      },
      // Keep data fresh for 60s so navigating between tabs doesn't re-fetch
      staleTime: 60_000,
      // Don't auto-refetch on window focus — phones get backgrounded often
      refetchOnWindowFocus: false,
      // Don't auto-refetch when the network reconnects mid-session — the user
      // can pull-to-refresh if they want fresh data.
      refetchOnReconnect: false,
    },
    mutations: { retry: 0 },
  },
});

// Nothing fetched for one account may be shown to the next one.
onSignOut(() => queryClient.clear());

function Splash() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white }}>
      <ActivityIndicator color={colors.brand500} />
    </View>
  );
}

/** Release builds with an unusable API URL stop here instead of talking to the wrong server. */
function ConfigErrorScreen({ reason }: { reason: string }) {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.white }}>
      <View style={{ flex: 1, padding: spacing.xl, justifyContent: 'center', gap: spacing.md }} accessibilityRole="alert">
        <Text style={{ fontFamily: font.heading, fontSize: fontSize.xl, color: colors.gray900 }}>App configuration error</Text>
        <Text style={{ fontFamily: font.body, fontSize: fontSize.base, color: colors.gray700, lineHeight: 22 }}>
          This build of Umrah Connect does not have a valid server address, so it cannot sign you in safely.
        </Text>
        <Text style={{ fontFamily: font.body, fontSize: fontSize.sm, color: colors.gray500, lineHeight: 20 }}>{reason}</Text>
        <Text style={{ fontFamily: font.body, fontSize: fontSize.sm, color: colors.gray500, lineHeight: 20 }}>
          Please install the latest version from the App Store or Google Play, or contact support.
        </Text>
      </View>
    </SafeAreaView>
  );
}

function RootNavigator() {
  const status = useAuthStore((st) => st.status);
  const hydrate = useAuthStore((st) => st.hydrate);
  const termsRequired = useAuthStore((st) => !!st.profile?.termsRequired);
  const path = usePathname();

  useEffect(() => { void hydrate(); }, [hydrate]);

  if (status === 'loading') return <Splash />;
  const signedIn = status === 'signedIn';
  if (signedIn && termsRequired) {
    return (
      <>
        <StatusBar style="dark" />
        <AcceptTerms />
      </>
    );
  }

  return (
    <>
      <StatusBar style={signedIn ? statusBarStyle(path) : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.brand500 },
          headerTintColor: colors.white,
          headerTitleStyle: { fontFamily: 'Manrope_700Bold', color: colors.white },
          headerShadowVisible: false,
          // Without this iOS labels the back button with the route group name, e.g. "(tabs)".
          headerBackTitle: 'Back',
        }}
      >
        {/* Signed-out only. */}
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="(auth)" options={{ headerShown: false }} />
        </Stack.Protected>

        {/* Signed-in only: when the session ends these leave the history, so Back cannot reopen them. */}
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          {/* Screens that render their own GreenHeader — hide the stack header */}
          <Stack.Screen name="social" options={{ headerShown: false }} />
          <Stack.Screen name="messages" options={{ headerShown: false }} />
          {/* Screens using the default green stack header */}
          <Stack.Screen name="hotels" options={{ title: 'Hotels' }} />
          <Stack.Screen name="hotel/[id]" options={{ title: 'Hotel' }} />
          <Stack.Screen name="hotel-bookings" options={{ title: 'Hotel bookings' }} />
          <Stack.Screen name="transport" options={{ title: 'Transport' }} />
          <Stack.Screen name="trips" options={{ title: 'Transport trips' }} />
          <Stack.Screen name="packages" options={{ title: 'Packages' }} />
          <Stack.Screen name="groups" options={{ title: 'Trip Groups' }} />
          <Stack.Screen name="group/[id]" options={{ title: 'Group' }} />
          <Stack.Screen name="connections" options={{ title: 'Connections' }} />
          <Stack.Screen name="my-listings" options={{ title: 'My listings and quotes' }} />
          <Stack.Screen name="compliance" options={{ title: 'Visa & Compliance' }} />
          <Stack.Screen name="reports" options={{ title: 'Reports & Analytics' }} />
          <Stack.Screen name="settings" options={{ title: 'Profile & Settings' }} />
          <Stack.Screen name="booking/[id]" options={{ title: 'Booking' }} />
          <Stack.Screen name="listing/[id]" options={{ title: 'Service' }} />
          <Stack.Screen name="my-bookings" options={{ title: 'My bookings' }} />
          <Stack.Screen name="my-trips" options={{ title: 'My trips' }} />
          <Stack.Screen name="my-invoice/[id]" options={{ title: 'Invoice' }} />
          <Stack.Screen name="visa/[id]" options={{ title: 'Visa application' }} />
          <Stack.Screen name="visa-documents" options={{ title: 'Documents' }} />
          <Stack.Screen name="visa-request/[id]" options={{ title: 'Service request' }} />
          <Stack.Screen name="invoice/[id]" options={{ title: 'Invoice' }} />
          <Stack.Screen name="pilgrim/[id]" options={{ title: 'Traveler' }} />
          <Stack.Screen name="requests" options={{ title: 'Requests' }} />
          <Stack.Screen name="received-bookings" options={{ title: 'Bookings received' }} />
          <Stack.Screen name="request/[id]" options={{ title: 'Request' }} />
        </Stack.Protected>
      </Stack>
      <StaleNotice />
      <RepeatNotice />
      <SignInAgain />
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold,
    Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold,
    IBMPlexSansArabic_400Regular,
  });

  if (!fontsLoaded) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand500 }}>
        <ActivityIndicator color={colors.gold500} />
      </View>
    );
  }

  if (!apiConfig.ok) {
    return (
      <SafeAreaProvider>
        <ConfigErrorScreen reason={apiConfig.reason} />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <RootNavigator />
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
