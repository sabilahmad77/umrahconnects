import { useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, View } from 'react-native';
import { ChevronDown, X } from 'lucide-react-native';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { ListState } from '@/components/States';
import { SheetBody } from '@/components/Keyboard';
import { Text } from '@/components/Type';
import { usePagedList } from '@/hooks/use-api';
import { testId } from '@/lib/pure/test-id';
import { colors, fontSize, page, radius, spacing } from '@/lib/theme';

/** What a row and the closed field say about a record. */
export type RecordLabel = (item: any) => { title: string; detail?: string };

interface Props {
  label: string;
  value: any | null;
  onChange: (item: any | null) => void;
  describe: RecordLabel;
  /** A paged list endpoint, or `items` already loaded. */
  path?: string;
  params?: Record<string, unknown>;
  items?: any[];
  /** Whether the endpoint takes `search`. */
  searchable?: boolean;
  /** Hides records that cannot be chosen. */
  usable?: (item: any) => boolean;
  /** Offered first, and clears the field; leave out when a choice is required. */
  noneLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  empty: string;
}

/** A form field that picks one of the organization's records from a searchable list. */
export function RecordPicker(props: Props) {
  const [open, setOpen] = useState(false);
  const { label, value, describe, noneLabel, placeholder, disabled } = props;
  const shown = value ? describe(value).title : noneLabel ?? placeholder ?? 'Choose…';
  return (
    <View>
      <Text style={s.label}>{label}</Text>
      <Pressable testID={testId('pick', label)} onPress={() => setOpen(true)} disabled={disabled} style={[s.field, disabled && { opacity: 0.6 }]} accessibilityRole="button" accessibilityLabel={`${label}: ${shown}`} accessibilityState={{ disabled: !!disabled }}>
        <Text style={[s.value, !value && { color: colors.gray500 }]} numberOfLines={1}>{shown}</Text>
        <ChevronDown color={colors.gray400} size={18} />
      </Pressable>
      {open ? <PickerSheet {...props} onClose={() => setOpen(false)} /> : null}
    </View>
  );
}

function PickerSheet({ label, value, onChange, describe, path, params, items: given, searchable, usable, noneLabel, empty, onClose }: Props & { onClose: () => void }) {
  const [search, setSearch] = useState('');
  const query = useDebounced(search.trim());
  const list = usePagedList(['picker', path], path ?? '', { ...params, ...(searchable && query ? { search: query } : {}) }, { enabled: !!path });
  const rows = (given ?? list.items).filter((item: any) => !usable || usable(item) || item.id === value?.id);
  // Counting records that cannot be chosen would promise rows that are not on the list.
  const hidden = given ? 0 : list.items.length - rows.length;
  const choose = (item: any | null) => { onChange(item); onClose(); };
  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={onClose}>
      <SheetBody>
        <View style={s.header}>
          <Pressable testID="picker-close" onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.title} numberOfLines={1}>{label}</Text>
          <View style={{ width: 24 }} />
        </View>
        <FlatList
          data={rows}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ ...page, padding: spacing.lg, gap: spacing.sm }}
          ListHeaderComponent={
            <View style={{ gap: spacing.sm }}>
              {searchable ? <SearchField value={search} onChangeText={setSearch} placeholder="Search…" testID="picker-search" /> : null}
              {noneLabel ? <Row testID="picker-none" title={noneLabel} selected={!value} onPress={() => choose(null)} /> : null}
            </View>
          }
          renderItem={({ item }) => <Row {...describe(item)} selected={item.id === value?.id} onPress={() => choose(item)} />}
          ListEmptyComponent={given ? <Text style={s.empty}>{empty}</Text> : <ListState query={list} empty={{ title: query ? 'Nothing matches your search' : empty }} />}
          ListFooterComponent={given ? null : <PagedFooter loaded={rows.length} total={list.total == null ? list.total : list.total - hidden} hasMore={!!list.hasNextPage} loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onMore={() => void list.fetchNextPage()} />}
        />
      </SheetBody>
    </Modal>
  );
}

function Row({ title, detail, selected, onPress, testID = 'picker-row' }: { title: string; testID?: string; detail?: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable testID={testID} onPress={onPress} style={[s.row, selected && s.rowOn]} accessibilityRole="button" accessibilityState={{ selected }}>
      <Text style={s.value}>{title}</Text>
      {detail ? <Text style={s.detail}>{detail}</Text> : null}
    </Pressable>
  );
}

const s = StyleSheet.create({
  label: { fontSize: 11, fontWeight: '700', color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  field: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, paddingHorizontal: spacing.md, paddingVertical: 12 },
  value: { flex: 1, fontSize: fontSize.sm, color: colors.gray900 },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.gray100, backgroundColor: colors.white },
  title: { flex: 1, textAlign: 'center', fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  row: { padding: spacing.md, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200, backgroundColor: colors.white },
  rowOn: { borderColor: colors.brand500, backgroundColor: colors.brand50 },
  detail: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },
  empty: { fontSize: fontSize.sm, color: colors.gray500, textAlign: 'center', padding: spacing.xl },
});
