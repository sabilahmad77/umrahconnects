import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { FormScroll, SheetBody } from '@/components/Keyboard';
import { SignInAgain } from '@/components/SignInAgain';
import { colors, radius, spacing } from '@/lib/theme';

/**
 * A small window over a dimmed screen: a menu at the bottom, or a card in the middle.
 *
 * On iPhone it is an ordinary sheet. React Native reuses the views of a closed transparent Modal with
 * their "only this is on screen" mark still set, so from the second opening VoiceOver finds nothing in it
 * (github.com/react/react-native/issues/58361). Do not use a transparent Modal on iOS until that is fixed.
 *
 * `over` is another sheet that opens on top of this one. `scroll` is for content without a list of its own.
 */
export function Popup({ children, onClose, place, over, scroll }: {
  children: ReactNode; onClose: () => void; place: 'bottom' | 'center'; over?: ReactNode; scroll?: boolean;
}) {
  if (Platform.OS === 'ios') {
    return (
      <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={onClose}>
        <SheetBody>
          {scroll ? <FormScroll contentContainerStyle={s.content}>{children}</FormScroll> : <View style={[s.content, s.fill]}>{children}</View>}
        </SheetBody>
        {over}
      </Modal>
    );
  }
  const bottom = place === 'bottom';
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={s.fill}>
        {/* Not accessibility elements: an accessible parent hides every button inside it from a screen reader. */}
        <Pressable style={[s.backdrop, bottom ? s.atBottom : s.inCenter]} onPress={onClose} accessible={false}>
          <Pressable style={[s.content, bottom ? s.menu : s.card]} onPress={() => undefined} accessible={false}>{children}</Pressable>
        </Pressable>
        <SignInAgain />
      </KeyboardAvoidingView>
      {over}
    </Modal>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  atBottom: { justifyContent: 'flex-end' },
  inCenter: { alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  menu: { backgroundColor: colors.white, borderTopLeftRadius: radius['2xl'], borderTopRightRadius: radius['2xl'], paddingBottom: spacing['3xl'] },
  card: { backgroundColor: colors.white, borderRadius: radius.xl, width: '100%', maxWidth: 420, maxHeight: '80%' },
});
