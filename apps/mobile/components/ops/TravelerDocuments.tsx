import { useState } from 'react';
import * as WebBrowser from 'expo-web-browser';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { Card } from '@/components/UI';
import { Text } from '@/components/Type';
import { API_URL } from '@/lib/config';
import { openTravelerDocument } from '@/lib/documents';
import { resolveServerLink } from '@/lib/pure/config';
import { humanize, travelerDocumentKind } from '@/lib/pure/documents';
import { colors, fontSize, spacing } from '@/lib/theme';

/** The documents on a traveler record: private files, and web links recorded before files could be uploaded. */
export function TravelerDocuments({ documents }: { documents: any[] }) {
  const [opening, setOpening] = useState<string | null>(null);

  const open = async (doc: any, link: string | null) => {
    setOpening(doc.id);
    const problem = link
      ? await WebBrowser.openBrowserAsync(link).then(() => null, () => 'No browser on this device can open it.')
      : await openTravelerDocument(doc.id);
    setOpening(null);
    if (problem) Alert.alert('Could not open this document', problem);
  };

  return (
    <Card>
      <Text style={s.title}>Documents ({documents.length})</Text>
      {documents.length === 0 ? <Text style={s.meta}>None recorded. Files for a visa live on its application.</Text> : documents.map((d) => {
        const isLink = travelerDocumentKind(d) === 'link';
        const link = isLink ? resolveServerLink(d.fileUrl, { apiUrl: API_URL, isDev: __DEV__ }) : null;
        const usable = !isLink || !!link;
        const name = d.fileName ?? humanize(d.type);
        return (
          <Pressable key={d.id} testID="document-row" disabled={!usable || !!opening} onPress={() => void open(d, link)} style={s.item}
            accessibilityRole={usable ? (isLink ? 'link' : 'button') : undefined} accessibilityLabel={usable ? `Open ${name}` : name}>
            <View style={{ flex: 1 }}>
              <Text style={s.name} numberOfLines={1}>{name}</Text>
              <Text style={s.meta}>{humanize(d.type)}{d.expiresAt ? ` · expires ${new Date(d.expiresAt).toLocaleDateString()}` : ''}</Text>
              {isLink ? <Text style={s.meta}>{usable ? 'Web link, replace with a file' : 'Web link, cannot be opened on this device'}</Text> : null}
            </View>
            {opening === d.id ? <ActivityIndicator size="small" color={colors.brand600} /> : null}
          </Pressable>
        );
      })}
    </Card>
  );
}

const s = StyleSheet.create({
  title: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray800, marginBottom: spacing.sm },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  item: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.gray100 },
  name: { fontSize: fontSize.sm, color: colors.gray800, fontWeight: '600', flexShrink: 1 },
});
