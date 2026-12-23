import { StyleSheet, View } from 'react-native';
import { SmallButton } from '@/components/Actions';
import { Text } from '@/components/Type';
import type { useEditForm } from '@/hooks/use-edit-form';
import { humanize } from '@/lib/pure/documents';
import { changesBetween, describeValue } from '@/lib/pure/edits';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';

type Notice = ReturnType<typeof useEditForm<any>>['notice'];

/**
 * Says that somebody else saved the same record, brings in their version, and then lists what
 * changed. Goes in a FormSheet's `notice`, above the scrolling fields, so it is always in view.
 */
export function EditNotice({ notice, noun, labels = {}, describe = {} }: {
  notice: Notice; noun: string; labels?: Record<string, string>; describe?: Record<string, (value: any) => string>;
}) {
  const { conflict, own, loading, load, merged, shown, dismiss } = notice;
  if (own === 'saved') {
    return (
      <View style={[page, s.bar]}><View style={s.box} testID="edit-own-saved">
        <Text style={s.title} accessibilityRole="alert">Your changes to this {noun} are saved. The earlier try had arrived.</Text>
        <Text style={s.text}>You can close this form.</Text>
      </View></View>
    );
  }
  if (conflict) {
    return (
      <View style={[page, s.bar]}><View style={s.box} testID="edit-conflict">
        <Text style={s.title} accessibilityRole="alert">{own ? `This ${noun} was changed meanwhile, by your own earlier try or by someone else.` : `Someone else changed this ${noun} while you were editing it.`}</Text>
        <Text style={s.text}>Nothing was overwritten. {own ? 'Load the saved version' : 'Load their changes'} to continue; what you typed stays.</Text>
        <SmallButton title={own ? 'Load saved version' : 'Load their changes'} testID="edit-reload" busy={loading} onPress={load} />
      </View></View>
    );
  }
  if (!merged) return null;
  const name = (key: PropertyKey) => labels[String(key)] ?? humanize(String(key));
  const { taken, kept } = changesBetween(merged.before, merged.latest, shown);
  return (
    <View style={[page, s.bar]}><View style={s.box} testID="edit-merged">
      <Text style={s.title} accessibilityRole="alert">Their changes are loaded and yours are kept. Check the form, then save.</Text>
      {taken.length ? <Text style={s.text}>Updated: {taken.map(name).join(', ')}.</Text> : null}
      {kept.map((key) => (
        <Text key={String(key)} style={s.text}>{name(key)}: yours is shown. Theirs is {(describe[String(key)] ?? describeValue)(merged.latest[key])}.</Text>
      ))}
      <SmallButton title="OK" label="Hide this message" testID="edit-merged-ok" tone="quiet" onPress={dismiss} />
    </View></View>
  );
}

const s = StyleSheet.create({
  bar: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  box: { alignItems: 'flex-start', gap: spacing.sm, padding: spacing.md, backgroundColor: colors.gold50, borderRadius: radius.lg },
  title: { fontSize: fontSize.sm, fontWeight: '700', color: colors.gray900, lineHeight: 20 },
  text: { fontSize: fontSize.sm, color: colors.gray700, lineHeight: 20 },
});
