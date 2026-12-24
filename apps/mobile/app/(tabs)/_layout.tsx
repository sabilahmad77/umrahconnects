import { Tabs, useRouter } from 'expo-router';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Bell, Home, Plus, ShoppingBag, User } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuthStore } from '@/lib/auth-store';
import { canOpen, hasCapability } from '@/lib/pure/access';
import { colors, shadow } from '@/lib/theme';

// Center "+" action button — quick actions, limited to what the server profile allows.
function CenterButton() {
  const router = useRouter();
  const profile = useAuthStore((s) => s.profile);
  const options: { text: string; onPress?: () => void; style?: any }[] = [];
  if (hasCapability(profile, 'social:post:create') && canOpen(profile, 'social')) {
    options.push({ text: 'Share a post', onPress: () => router.push('/social' as any) });
  }
  if (canOpen(profile, 'marketplace')) {
    options.push({ text: 'Browse the marketplace', onPress: () => router.push('/(tabs)/market' as any) });
  }
  if (canOpen(profile, 'messages')) {
    options.push({ text: 'Messages', onPress: () => router.push('/messages' as any) });
  }
  if (options.length === 0) return <View style={{ flex: 1 }} />;
  // Android shows at most three buttons, so Cancel can be dropped there: Back or a tap outside must close it.
  const onPress = () => Alert.alert('Quick actions', undefined, [...options, { text: 'Cancel', style: 'cancel' }] as any, { cancelable: true });
  return (
    <View style={s.centerWrap} pointerEvents="box-none">
      <Pressable testID="tab-quick-actions" style={s.center} onPress={onPress} accessibilityRole="button" accessibilityLabel="Quick actions">
        <Plus color={colors.white} size={26} />
      </Pressable>
    </View>
  );
}

export default function TabsLayout() {
  const profile = useAuthStore((st) => st.profile);
  // Room for the home indicator or the Android navigation buttons.
  const bottom = Math.max(useSafeAreaInsets().bottom, 10);
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.brand500,
        tabBarInactiveTintColor: colors.gray400,
        tabBarStyle: {
          backgroundColor: colors.white,
          borderTopColor: colors.gray100,
          height: 60 + bottom,
          paddingBottom: bottom,
          paddingTop: 10,
        },
        tabBarLabelStyle: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
        // The bar has a fixed height. On iPhone this is already the default.
        tabBarAllowFontScaling: false,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ tabBarButtonTestID: 'tab-home', title: 'Home', tabBarIcon: ({ color, size }) => <Home color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="market"
        options={{ tabBarButtonTestID: 'tab-marketplace', href: canOpen(profile, 'marketplace') ? undefined : null, title: 'Marketplace', tabBarIcon: ({ color, size }) => <ShoppingBag color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="create"
        options={{
          title: '',
          tabBarButton: () => <CenterButton />,
        }}
      />
      <Tabs.Screen
        name="alerts"
        options={{ tabBarButtonTestID: 'tab-alerts', title: 'Alerts', tabBarIcon: ({ color, size }) => <Bell color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="more"
        options={{ tabBarButtonTestID: 'tab-profile', title: 'Profile', tabBarIcon: ({ color, size }) => <User color={color} size={size} /> }}
      />

      {/* Hidden routes still reachable via navigation from Home/Profile */}
      <Tabs.Screen name="pilgrims" options={{ href: null }} />
      <Tabs.Screen name="bookings" options={{ href: null }} />
      <Tabs.Screen name="finance" options={{ href: null }} />
    </Tabs>
  );
}

const s = StyleSheet.create({
  centerWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  center: {
    width: 58, height: 58, borderRadius: 29, backgroundColor: colors.brand500,
    alignItems: 'center', justifyContent: 'center', marginTop: -22,
    borderWidth: 4, borderColor: colors.white, ...shadow.raised,
  },
});
