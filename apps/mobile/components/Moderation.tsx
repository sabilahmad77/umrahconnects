import { useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Ban, Flag, X } from 'lucide-react-native';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import {
  moderationActions, REPORT_NOTE_MAX, REPORT_REASONS, reportBody, reportTitle, type ReportReason, type ReportTarget,
} from '@/lib/pure/moderation';
import { useBlockUser, useReport } from '@/hooks/use-api';
import { testId } from '@/lib/pure/test-id';
import { colors, font, fontSize, radius, spacing } from '@/lib/theme';
import { SignInAgain } from '@/components/SignInAgain';
import { Text, TextInput } from '@/components/Type';

export interface ModerationTarget {
  type: ReportTarget;
  /** The id reported: the post, comment or message id, or the user id for a profile. */
  id: string;
  /** Who it is from, for the confirmation text. */
  name?: string;
  /** The item as the API returned it (for `isMine` and the author's user id). */
  item: unknown;
}

/**
 * The "…" sheet on a post, comment, message or profile: report it, or block the person.
 * Nothing is hidden on the device until the server accepts the block.
 */
export function ModerationSheet({ target, onClose }: { target: ModerationTarget | null; onClose: () => void }) {
  const viewerId = useAuthStore((st) => st.profile?.id ?? null);
  const report = useReport();
  const block = useBlockUser();
  const [step, setStep] = useState<'menu' | 'report'>('menu');
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');

  const close = () => { setStep('menu'); setReason(null); setNote(''); onClose(); };
  if (!target) return null;
  const actions = moderationActions(target.item, viewerId);
  const who = target.name || 'this person';

  const sendReport = async () => {
    const body = reason ? reportBody(target.type, target.id, reason, note) : null;
    if (!body) return;
    try {
      await report.mutateAsync(body);
      close();
      Alert.alert('Thanks for reporting', 'Our moderators will review it. We may remove content that breaks the community rules.');
    } catch (e) {
      Alert.alert('Report not sent', describeApiError(e).message);
    }
  };

  const confirmBlock = (userId: string) => Alert.alert(
    `Block ${who}?`,
    'You will no longer see their posts or receive their messages. You can unblock them in Profile & Settings.',
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block', style: 'destructive', onPress: async () => {
          try { await block.mutateAsync(userId); close(); Alert.alert('Blocked', `${who} is blocked.`); }
          catch (e) { Alert.alert('Could not block', describeApiError(e).message); }
        },
      },
    ],
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        {/* Not accessibility elements: on iOS an accessible parent hides every button inside it from VoiceOver. */}
        <Pressable style={s.backdrop} onPress={close} accessible={false}>
          <Pressable style={s.sheet} onPress={() => undefined} accessible={false}>
            <View style={s.head}>
              <Text style={s.title}>{step === 'report' ? reportTitle(target.type) : 'Options'}</Text>
              <Pressable testID="moderation-close" onPress={close} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close"><X color={colors.gray500} size={20} /></Pressable>
            </View>

            {step === 'menu' ? (
              <View style={{ gap: spacing.sm }}>
                {actions.report ? (
                  <Pressable testID="moderation-report" style={s.option} onPress={() => setStep('report')} accessibilityRole="button">
                    <Flag color={colors.red600} size={18} /><Text style={s.optionText}>{reportTitle(target.type)}</Text>
                  </Pressable>
                ) : null}
                {actions.block ? (
                  <Pressable testID="moderation-block" style={s.option} onPress={() => confirmBlock(actions.block!)} disabled={block.isPending} accessibilityRole="button">
                    <Ban color={colors.red600} size={18} /><Text style={s.optionText}>Block {who}</Text>
                  </Pressable>
                ) : null}
                {!actions.report && !actions.block ? <Text style={s.meta}>This is yours.</Text> : null}
              </View>
            ) : (
              <View style={{ gap: spacing.sm }}>
                <Text style={s.meta}>Why are you reporting this?</Text>
                {REPORT_REASONS.map((r) => (
                  <Pressable key={r.key} testID={testId('reason', r.key)} onPress={() => setReason(r.key)} style={[s.reason, reason === r.key && s.reasonOn]}
                    accessibilityRole="radio" accessibilityState={{ selected: reason === r.key }}>
                    <Text style={[s.reasonText, reason === r.key && { color: colors.brand700 }]}>{r.label}</Text>
                  </Pressable>
                ))}
                <TextInput testID="report-details" value={note} onChangeText={setNote} placeholder="Add details (optional)" placeholderTextColor={colors.gray400}
                  maxLength={REPORT_NOTE_MAX} multiline style={s.note} accessibilityLabel="Report details" />
                <Pressable testID="report-send" onPress={sendReport} disabled={!reason || report.isPending} style={[s.submit, (!reason || report.isPending) && { opacity: 0.6 }]} accessibilityRole="button">
                  {report.isPending ? <ActivityIndicator color={colors.white} /> : <Text style={s.submitText}>Send report</Text>}
                </Pressable>
              </View>
            )}
          </Pressable>
        </Pressable>
        <SignInAgain />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: radius['2xl'], borderTopRightRadius: radius['2xl'], padding: spacing.lg, paddingBottom: spacing['3xl'], gap: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  meta: { fontSize: fontSize.sm, color: colors.gray500, fontFamily: font.body },
  option: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 14, paddingHorizontal: spacing.md, borderRadius: radius.lg, backgroundColor: colors.gray50 },
  optionText: { fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.bodySemi },
  reason: { paddingVertical: 12, paddingHorizontal: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200 },
  reasonOn: { borderColor: colors.brand500, backgroundColor: colors.brand50 },
  reasonText: { fontSize: fontSize.sm, color: colors.gray700, fontFamily: font.bodyMedium },
  note: { minHeight: 64, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, padding: spacing.md, fontSize: fontSize.sm, color: colors.gray900, fontFamily: font.body, textAlignVertical: 'top' },
  submit: { backgroundColor: colors.red600, borderRadius: radius.lg, paddingVertical: 14, alignItems: 'center' },
  submitText: { color: colors.white, fontFamily: font.bodySemi, fontSize: fontSize.sm },
});
