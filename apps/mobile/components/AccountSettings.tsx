import { type ComponentProps, type ReactNode, useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, View } from 'react-native';
import { alertFailure, confirmAction, SmallButton } from '@/components/Actions';
import { ChipPicker, Field, FormSheet } from '@/components/Forms';
import { ErrorState } from '@/components/States';
import { Text } from '@/components/Type';
import { Card } from '@/components/UI';
import { useApiAction, useApiGet } from '@/hooks/use-api';
import { describeApiError } from '@/lib/api';
import { useAuthStore } from '@/lib/auth-store';
import { CATEGORIES, EMAIL_LANGUAGES, passwordProblem, type NotificationCategory } from '@/lib/pure/preferences';
import { colors, font, fontSize, spacing } from '@/lib/theme';

/** Password, email verification and sign-out on every device. */
export function SecurityCard() {
  const profile = useAuthStore((st) => st.profile);
  const signOut = useAuthStore((st) => st.signOut);
  const act = useApiAction();
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const email = profile?.email ?? '';

  const sendMail = (path: string, body: unknown, sent: string) => {
    setNote(null);
    act.mutate({ path, body }, { onSuccess: () => setNote(sent), onError: alertFailure('Email not sent') });
  };
  const everywhere = () => confirmAction('Sign out of every device?', 'You will need to sign in again on every device, including this one.', 'Sign out everywhere', () =>
    act.mutate({ path: '/auth/logout-all', body: {} }, { onSuccess: () => void signOut('You are signed out on every device.'), onError: alertFailure('Not signed out') }));

  return (
    <Card style={{ gap: spacing.md }}>
      <Text style={s.title}>Security</Text>
      {profile?.emailVerified || !email ? null : (
        <Line title="Confirm your email" text={`We send a link to ${email}.`}>
          <SmallButton title="Send link" busy={act.isPending} onPress={() => sendMail('/auth/verify-email/request', {}, `We sent a confirmation link to ${email}.`)} />
        </Line>
      )}
      {profile?.hasPassword === false ? (
        <Line title="Password" text="You sign in with Google. To add a password, we email you a link to choose one.">
          <SmallButton title="Send link" busy={act.isPending} disabled={!email} onPress={() => sendMail('/auth/forgot-password', { email }, `We sent a link to ${email}. Open it within 30 minutes to choose a password.`)} />
        </Line>
      ) : (
        <Line title="Password" text="Changing it signs you out on every device.">
          <SmallButton title="Change" label="Change password" tone="quiet" onPress={() => setChanging(true)} />
        </Line>
      )}
      <Line title="Sign out everywhere" text="Ends every session of your account, including this one.">
        <SmallButton title="Sign out" label="Sign out everywhere" tone="danger" disabled={act.isPending} onPress={everywhere} />
      </Line>
      {note ? <Text style={s.note} accessibilityRole="alert">{note}</Text> : null}
      {changing ? <ChangePassword onClose={() => setChanging(false)} /> : null}
    </Card>
  );
}

/** The server ends every session after a change, so success returns to the sign-in screen. */
function ChangePassword({ onClose }: { onClose: () => void }) {
  const signOut = useAuthStore((st) => st.signOut);
  const act = useApiAction();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    const problem = passwordProblem(current, next, again);
    setError(problem);
    if (problem) return;
    act.mutate({ path: '/auth/change-password', body: { currentPassword: current, newPassword: next } }, {
      onSuccess: () => { onClose(); void signOut('Password changed. Sign in with your new password.'); },
      onError: (e) => setError(describeApiError(e).message),
    });
  };
  const secret: Partial<ComponentProps<typeof Field>> = { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, maxLength: 128 };
  return (
    <FormSheet title="Change password" cta="Save" busy={act.isPending} error={error} onClose={onClose} onSubmit={submit}>
      <Field label="Current password" value={current} onChangeText={setCurrent} textContentType="password" autoComplete="current-password" {...secret} />
      <Field label="New password" value={next} onChangeText={setNext} textContentType="newPassword" autoComplete="new-password" {...secret} />
      <Field label="Confirm new password" value={again} onChangeText={setAgain} textContentType="newPassword" autoComplete="new-password" {...secret} />
      <Text style={s.text}>Use at least 8 characters with a letter and a number. You will be signed out on every device, including this one.</Text>
    </FormSheet>
  );
}

interface Preferences {
  locale: string;
  timezone: string;
  notifications: { inApp: Record<string, boolean> };
  enforcement: { inApp: boolean };
}

/** Which notifications the person gets, and the language and time zone of emails. Each change saves at once. */
export function PreferencesCard() {
  const prefs = useApiGet<Preferences>('/users/me/preferences');
  const act = useApiAction('get');
  const saved = prefs.data;
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const save = (body: unknown) => act.mutate({ method: 'put', path: '/users/me/preferences', body }, { onError: alertFailure('Preferences not saved') });
  const pending = act.isPending ? (act.variables?.body as { notifications?: { inApp?: Record<string, boolean> } } | undefined)?.notifications?.inApp : undefined;
  const isOn = (key: NotificationCategory) => pending?.[key] ?? saved?.notifications.inApp[key] ?? true;

  return (
    <Card style={{ gap: spacing.md }}>
      <Text style={s.title}>Notifications and emails</Text>
      {prefs.isLoading ? <ActivityIndicator color={colors.brand500} /> : !saved ? <ErrorState error={prefs.error} onRetry={() => void prefs.refetch()} compact /> : (
        <>
          {saved.enforcement.inApp ? <Text style={s.text}>Important ones, such as a confirmed booking, are also sent to your confirmed email address. Switching a type off stops both.</Text> : null}
          {saved.enforcement.inApp ? CATEGORIES.map((c) => (
            <Line key={c.key} title={c.label} text={c.text}>
              <Switch value={isOn(c.key)} disabled={act.isPending} onValueChange={(on) => save({ notifications: { inApp: { [c.key]: on } } })}
                trackColor={{ true: colors.brand500, false: colors.gray300 }} accessibilityLabel={c.label} />
            </Line>
          )) : <Text style={s.text}>Every notification is delivered. Choosing types is not available yet.</Text>}
          <ChipPicker label="Email language" options={Object.keys(EMAIL_LANGUAGES)} value={saved.locale} onChange={(locale) => { if (locale !== saved.locale && !act.isPending) save({ locale }); }} format={(l) => EMAIL_LANGUAGES[l] ?? l} />
          <Line title="Time zone for emails" text={saved.timezone.replace(/_/g, ' ')}>
            {device && device !== saved.timezone ? <SmallButton title="Use this phone's" label="Use this phone's time zone" tone="quiet" disabled={act.isPending} onPress={() => save({ timezone: device })} /> : null}
          </Line>
        </>
      )}
    </Card>
  );
}

function Line({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <View style={s.line}>
      <View style={{ flex: 1 }}>
        <Text style={s.name}>{title}</Text>
        <Text style={s.text}>{text}</Text>
      </View>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.base, fontFamily: font.headingSemi, color: colors.gray900 },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  name: { fontSize: fontSize.sm, fontFamily: font.bodySemi, color: colors.gray800 },
  text: { fontSize: fontSize.xs, color: colors.gray500, lineHeight: 17 },
  note: { fontSize: fontSize.sm, color: colors.green600, lineHeight: 20 },
});
