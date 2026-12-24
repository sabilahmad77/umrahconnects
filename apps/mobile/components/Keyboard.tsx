import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  Keyboard, KeyboardAvoidingView, Platform, ScrollView, type ScrollViewProps, StyleSheet, useWindowDimensions, View,
} from 'react-native';
import { usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SignInAgain } from '@/components/SignInAgain';
import { statusBarStyle } from '@/lib/pure/status-bar';
import { colors } from '@/lib/theme';

/**
 * Keeping inputs above the keyboard.
 *
 * iOS: a form's ScrollView adjusts its own insets and scrolls to the focused field.
 * Android: Expo apps draw edge to edge, so the window no longer shrinks for the keyboard and
 * the view has to make room itself.
 */

/** A form's scroll area. Put it inside `FormScreen` or `SheetBody`. */
export function FormScroll(props: ScrollViewProps) {
  return <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" {...props} />;
}

/**
 * A whole screen holding a form. On Android it measures how far below the top of the window it starts:
 * the header height that the navigation library reports there is in pixels, not in layout points.
 * (`measureInWindow` would leave out the status bar, which the app draws behind.)
 */
export function FormScreen({ children }: { children: ReactNode }) {
  const screen = useRef<View>(null);
  const [top, setTop] = useState(0);
  if (Platform.OS !== 'android') return <View style={s.fill}>{children}</View>;
  return (
    <View ref={screen} onLayout={() => screen.current?.measure((_x, _y, _width, _height, _pageX, pageY) => setTop(pageY))} style={s.fill}>
      <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={top} style={s.fill}>{children}</KeyboardAvoidingView>
    </View>
  );
}

/** A full-height screen with an input bar at the bottom, such as a conversation. Must start at the top of the window. */
export function ChatScreen({ children }: { children: ReactNode }) {
  return <KeyboardAvoidingView behavior="padding" style={s.sheet}>{children}</KeyboardAvoidingView>;
}

/**
 * The content of a `presentationStyle="formSheet"` modal.
 * On Android the modal fills the window, so a strip behind the status bar keeps the content clear
 * of it, in a colour its icons (which stay as the screen below set them) can be read on. On iOS it is
 * a card that starts below the top of the screen; with `bar` (an input bar at the bottom) that gap
 * is measured, because KeyboardAvoidingView would otherwise lift the bar too little.
 */
export function SheetBody({ children, bar = false }: { children: ReactNode; bar?: boolean }) {
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const strip = statusBarStyle(usePathname()) === 'light' ? colors.brand500 : colors.white;
  const [height, setHeight] = useState(0);
  if (Platform.OS === 'ios' && !bar) return <View style={s.sheet}>{children}<SignInAgain /></View>;
  const gap = Platform.OS === 'ios' && height ? Math.max(0, window.height - height) : 0;
  // An iPad centres the card, so half of the gap is above it.
  const above = Platform.OS === 'ios' && Platform.isPad ? gap / 2 : gap;
  return (
    <KeyboardAvoidingView
      behavior="padding"
      keyboardVerticalOffset={above}
      onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      style={s.sheet}
    >
      {Platform.OS === 'android' ? <View style={{ height: insets.top, backgroundColor: strip }} /> : null}
      {children}
      <SignInAgain />
    </KeyboardAvoidingView>
  );
}

/** Space an input bar keeps below itself for the home indicator or navigation buttons; none while the keyboard covers them. */
export function useBarInset(): number {
  const { bottom } = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setOpen(true));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return open ? 0 : bottom;
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  sheet: { flex: 1, backgroundColor: colors.gray50 },
});
