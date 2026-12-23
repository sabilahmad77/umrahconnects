import { ReactNode, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, TextInputProps, View } from 'react-native';
import { X } from 'lucide-react-native';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';
import { FormScroll, SheetBody } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

export function Field({ label, error, ...rest }: { label: string; error?: string | null } & TextInputProps) {
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput testID={testId('field', label)} {...rest} accessibilityLabel={label} placeholderTextColor={colors.gray400} style={[s.input, rest.multiline && s.multiline, rest.style]} />
      {error ? <Text style={s.fieldError}>{error}</Text> : null}
    </View>
  );
}

export function ChipPicker({ label, options, value, onChange, format }: { label: string; options: readonly string[]; value: string; onChange: (v: string) => void; format?: (v: string) => string }) {
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
        {options.map((option) => (
          <Pressable key={option} testID={testId('option', label, option)} onPress={() => onChange(option)} style={[s.chip, value === option && s.chipActive]} accessibilityRole="button" accessibilityState={{ selected: value === option }}>
            <Text style={[s.chipText, value === option && s.chipTextActive]}>{format ? format(option) : option}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

/** A full-sheet form. Stays open with the server's refusal; never closes while a request is running. */
/** `notice`, like the error, stays above the scrolling fields. */
export function FormSheet({ title, cta, busy, error, notice, onClose, onSubmit, children }: {
  title: string; cta: string; busy?: boolean; error?: string | null; notice?: ReactNode; onClose: () => void; onSubmit: () => void; children: ReactNode;
}) {
  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={() => { if (!busy) onClose(); }}>
      <SheetBody>
        <View style={s.header}>
          <Pressable testID="sheet-close" onPress={onClose} disabled={busy} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.title} numberOfLines={1}>{title}</Text>
          <Pressable testID="sheet-submit" onPress={onSubmit} disabled={busy} accessibilityRole="button" accessibilityLabel={cta} accessibilityState={{ disabled: !!busy, busy: !!busy }} hitSlop={8}>
            {busy ? <ActivityIndicator color={colors.brand600} /> : <Text style={s.cta}>{cta}</Text>}
          </Pressable>
        </View>
        {/* Outside the scroll area: a form scrolled to its last field would otherwise hide why it was refused. */}
        {error ? <View style={[page, s.errorBar]}><Text testID="sheet-error" style={s.error} accessibilityRole="alert">{error}</Text></View> : null}
        {notice}
        <FormScroll contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.md }}>
          {children}
        </FormScroll>
      </SheetBody>
    </Modal>
  );
}

export interface ReasonPrompt {
  title: string;
  label: string;
  placeholder?: string;
  cta: string;
  /** Minimum length; 0 makes the reason optional. */
  minLength: number;
  onSubmit: (value: string) => Promise<unknown>;
}

/** Captures a reason for a recorded decision; the server's answer decides whether it closes. */
export function ReasonSheet({ prompt, onClose, describeError }: { prompt: ReasonPrompt; onClose: () => void; describeError: (e: unknown) => string }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (busy) return;
    if (value.trim().length < prompt.minLength) {
      setError(`Enter at least ${prompt.minLength} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await prompt.onSubmit(value.trim());
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormSheet title={prompt.title} cta={prompt.cta} busy={busy} error={error} onClose={onClose} onSubmit={() => void submit()}>
      <Field label={prompt.label} value={value} onChangeText={setValue} placeholder={prompt.placeholder} multiline autoFocus maxLength={2000} />
    </FormSheet>
  );
}

const s = StyleSheet.create({
  label: { fontSize: 11, fontWeight: '700', color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  input: {
    backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200,
    paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.sm, color: colors.gray900,
  },
  multiline: { minHeight: 90, textAlignVertical: 'top' },
  fieldError: { fontSize: fontSize.xs, color: colors.red600, marginTop: 4 },
  chip: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: radius.full, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.gray200 },
  chipActive: { backgroundColor: colors.brand50, borderColor: colors.brand500 },
  chipText: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '600' },
  chipTextActive: { color: colors.brand700 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.gray100, backgroundColor: colors.white },
  title: { flex: 1, textAlign: 'center', fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  cta: { color: colors.brand600, fontWeight: '700', fontSize: fontSize.base },
  errorBar: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  error: { backgroundColor: colors.red50, color: colors.red600, borderRadius: radius.lg, padding: spacing.md, fontSize: fontSize.sm, lineHeight: 20 },
});
