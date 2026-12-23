import { useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Bus, MapPin, Plus, UserCircle, X } from 'lucide-react-native';
import { Card, StatusBadge } from '@/components/UI';
import { ListState, num, RequireModule, useRefresh } from '@/components/States';
import { PagedFooter, SearchField, useDebounced } from '@/components/ListControls';
import { countLabel, searchParam } from '@/lib/pure/lists';
import { plainAmount } from '@/lib/pure/numbers';
import { useAuthStore } from '@/lib/auth-store';
import { hasCapability } from '@/lib/pure/access';
import {
  useCreateDriver, useCreateRoute, useCreateVehicle, usePagedList, useTransportStats,
} from '@/hooks/use-api';
import { isIsoDate } from '@/lib/pure/documents';
import { describeApiError } from '@/lib/api';
import { colors, fontSize, radius, spacing } from '@/lib/theme';
import { FormScroll, SheetBody } from '@/components/Keyboard';
import { Text, TextInput } from '@/components/Type';

type Tab = 'vehicles' | 'drivers' | 'routes';

const SEARCH_HINT: Record<Tab, string> = {
  vehicles: 'Search plate, name or model…',
  drivers: 'Search name, phone or licence…',
  routes: 'Search route or city…',
};

export default function TransportRoute() {
  return <RequireModule module="transport"><TransportScreen /></RequireModule>;
}

function TransportScreen() {
  const profile = useAuthStore((st) => st.profile);
  const canManage = hasCapability(profile, 'transport:vehicle:manage');
  const [tab, setTab] = useState<Tab>('vehicles');
  const [open, setOpen] = useState(false);

  const [search, setSearch] = useState('');
  const query = searchParam(useDebounced(search));
  // Each tab is searched and paged by the server; only the open tab loads.
  const vehicles = usePagedList(['transport', 'vehicles'], '/transport/vehicles', { search: query }, { enabled: tab === 'vehicles' });
  const drivers = usePagedList(['transport', 'drivers'], '/transport/drivers', { search: query }, { enabled: tab === 'drivers' });
  const routes = usePagedList(['transport', 'routes'], '/transport/routes', { search: query }, { enabled: tab === 'routes' });
  const stats = useTransportStats();

  const data = tab === 'vehicles' ? vehicles : tab === 'drivers' ? drivers : routes;
  const items: any[] = data.items;
  const { refreshing, onRefresh } = useRefresh(data, stats);

  return (
    <View style={{ flex: 1, backgroundColor: colors.gray50 }}>
      <FlatList
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: 120 }}
        data={items}
        keyExtractor={(it, idx) => String(it?.id ?? idx)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View>
            <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md }}>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Vehicles</Text>
                <Text style={s.statValue}>{num(stats.data?.vehicles?.total)}</Text>
              </Card>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Drivers</Text>
                <Text style={s.statValue}>{num(stats.data?.drivers?.total)}</Text>
              </Card>
              <Card style={{ flex: 1 }}>
                <Text style={s.statLabel}>Routes</Text>
                <Text style={s.statValue}>{num(stats.data?.routes?.total)}</Text>
              </Card>
            </View>
            <View style={s.tabRow}>
              {(['vehicles', 'drivers', 'routes'] as Tab[]).map(t => (
                <Pressable
                  key={t}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: tab === t }}
                  onPress={() => setTab(t)}
                  style={[s.tab, tab === t && s.tabActive]}
                >
                  <Text style={[s.tabText, tab === t && s.tabTextActive]}>{t}</Text>
                </Pressable>
              ))}
            </View>
            <View style={{ marginBottom: spacing.md }}>
              <SearchField value={search} onChangeText={setSearch} placeholder={SEARCH_HINT[tab]} />
            </View>
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) =>
          tab === 'vehicles' ? <VehicleCard item={item} /> :
          tab === 'drivers'  ? <DriverCard item={item} /> :
                               <RouteCard item={item} />
        }
        ListEmptyComponent={
          <ListState query={data} empty={{ icon: <Bus color={colors.gray300} size={40} />, title: query ? `No ${tab} match your search` : `No ${tab} yet`, subtitle: !query && canManage ? `Tap + to add a ${tab.slice(0, -1)}.` : undefined }} />
        }
        ListFooterComponent={
          <PagedFooter loaded={items.length} total={data.total} hasMore={!!data.hasNextPage} loading={data.isFetchingNextPage} failed={data.isFetchNextPageError} onMore={() => void data.fetchNextPage()} />
        }
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      />

      {canManage ? (
        <Pressable style={s.fab} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`Add ${tab.slice(0, -1)}`}>
          <Plus color={colors.white} size={24} />
        </Pressable>
      ) : null}

      {open && tab === 'vehicles' && <AddVehicleModal onClose={() => setOpen(false)} />}
      {open && tab === 'drivers' && <AddDriverModal onClose={() => setOpen(false)} />}
      {open && tab === 'routes' && <AddRouteModal onClose={() => setOpen(false)} />}
    </View>
  );
}

function VehicleCard({ item }: { item: any }) {
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <View style={[s.iconBox, { backgroundColor: colors.purple50 }]}>
          <Bus color={colors.purple600} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{item.name || [item.brand ?? item.make, item.model].filter(Boolean).join(' ') || String(item.type ?? 'Vehicle').replace(/_/g, ' ')}</Text>
          <Text style={s.meta}>{item.plateNumber ?? item.licensePlate ?? '—'} · {countLabel(item.capacity, 'seat')}</Text>
        </View>
        <StatusBadge label={item.status ? String(item.status).replace(/_/g, ' ') : '—'} tone={item.status === 'AVAILABLE' ? 'green' : 'gray'} />
      </View>
    </Card>
  );
}
function DriverCard({ item }: { item: any }) {
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <View style={[s.iconBox, { backgroundColor: colors.blue50 }]}>
          <UserCircle color={colors.blue600} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{item.firstName} {item.lastName}</Text>
          <Text style={s.meta}>{item.licenseNumber ?? '—'} · {item.phone ?? ''}</Text>
        </View>
        <StatusBadge label={item.status ? String(item.status).replace(/_/g, ' ') : '—'} tone="blue" />
      </View>
    </Card>
  );
}
function RouteCard({ item }: { item: any }) {
  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: spacing.md }}>
        <View style={[s.iconBox, { backgroundColor: colors.green50 }]}>
          <MapPin color={colors.green600} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{item.name}</Text>
          <Text style={s.meta}>{item.originCity ?? '—'} → {item.destCity ?? item.destinationCity ?? '—'}</Text>
        </View>
      </View>
    </Card>
  );
}

function AddVehicleModal({ onClose }: { onClose: () => void }) {
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [plateNumber, setPlateNumber] = useState('');
  const [capacity, setCapacity] = useState('');
  const [type, setType] = useState('VAN');
  const createM = useCreateVehicle();

  const submit = async () => {
    const seats = Number(plainAmount(capacity));
    if (!make.trim() || !model.trim() || !plateNumber.trim() || !seats) {
      return Alert.alert('Required', 'Make, model, capacity and plate number are required.');
    }
    try {
      await createM.mutateAsync({
        make: make.trim(), model: model.trim(), year: Number(year) || undefined,
        plateNumber: plateNumber.trim(), capacity: seats, type,
      });
      onClose();
      Alert.alert('Vehicle added');
    } catch (e) {
      Alert.alert('Could not create vehicle', describeApiError(e).message);
    }
  };

  return (
    <FormModal title="Add vehicle" onClose={onClose} onSave={submit} loading={createM.isPending}>
      <Field label="Make *" value={make} onChangeText={setMake} placeholder="Mercedes" />
      <Field label="Model *" value={model} onChangeText={setModel} placeholder="Sprinter" />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Year" value={year} onChangeText={setYear} keyboardType="numeric" /></View>
        <View style={{ flex: 1 }}><Field label="Capacity *" value={capacity} onChangeText={setCapacity} keyboardType="numeric" /></View>
      </View>
      <Field label="Plate number *" value={plateNumber} onChangeText={setPlateNumber} autoCapitalize="characters" />
      <PickerRow label="Type" value={type} options={['VAN', 'BUS', 'CAR', 'COASTER']} onChange={setType} />
    </FormModal>
  );
}

function AddDriverModal({ onClose }: { onClose: () => void }) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [licenseNumber, setLicenseNumber] = useState('');
  const [licenseExpiry, setLicenseExpiry] = useState('');
  const createM = useCreateDriver();

  const submit = async () => {
    if (!firstName.trim() || !lastName.trim() || !phone.trim() || !licenseNumber.trim()) {
      return Alert.alert('Required', 'Name, phone and license number are required.');
    }
    if (licenseExpiry && !isIsoDate(licenseExpiry)) return Alert.alert('Check the date', 'Use the format YYYY-MM-DD for the license expiry.');
    try {
      await createM.mutateAsync({
        firstName: firstName.trim(), lastName: lastName.trim(),
        phone: phone.trim(), licenseNumber: licenseNumber.trim(), licenseExpiry: licenseExpiry || undefined,
      });
      onClose();
      Alert.alert('Driver added');
    } catch (e) {
      Alert.alert('Could not create driver', describeApiError(e).message);
    }
  };

  return (
    <FormModal title="Add driver" onClose={onClose} onSave={submit} loading={createM.isPending}>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="First name *" value={firstName} onChangeText={setFirstName} /></View>
        <View style={{ flex: 1 }}><Field label="Last name *" value={lastName} onChangeText={setLastName} /></View>
      </View>
      <Field label="Phone *" value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="+966500000000" />
      <Field label="License number *" value={licenseNumber} onChangeText={setLicenseNumber} autoCapitalize="characters" />
      <Field label="License expiry (YYYY-MM-DD)" keyboardType="numbers-and-punctuation" value={licenseExpiry} onChangeText={setLicenseExpiry} />
    </FormModal>
  );
}

function AddRouteModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [originCity, setOriginCity] = useState('Madinah');
  const [destCity, setDestCity] = useState('Makkah');
  const [distanceKm, setDistanceKm] = useState('');
  const [estimatedDuration, setEstimatedDuration] = useState('');
  const createM = useCreateRoute();

  const submit = async () => {
    if (!name.trim()) return Alert.alert('Route name required');
    const distance = distanceKm.trim() ? Number(plainAmount(distanceKm)) : undefined;
    const minutes = estimatedDuration.trim() ? Number(plainAmount(estimatedDuration)) : undefined;
    if (Number.isNaN(distance) || Number.isNaN(minutes)) return Alert.alert('Check the numbers', 'Enter the distance and duration as plain numbers.');
    try {
      await createM.mutateAsync({
        name: name.trim(),
        originCity: originCity.trim() || undefined,
        destCity: destCity.trim() || undefined,
        distanceKm: distance || undefined,
        estimatedDuration: minutes || undefined,
      });
      onClose();
      Alert.alert('Route added');
    } catch (e) {
      Alert.alert('Could not create route', describeApiError(e).message);
    }
  };

  return (
    <FormModal title="Add route" onClose={onClose} onSave={submit} loading={createM.isPending}>
      <Field label="Route name *" value={name} onChangeText={setName} placeholder="Madinah ↔ Makkah" />
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Origin city" value={originCity} onChangeText={setOriginCity} /></View>
        <View style={{ flex: 1 }}><Field label="Destination city" value={destCity} onChangeText={setDestCity} /></View>
      </View>
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        <View style={{ flex: 1 }}><Field label="Distance (km)" value={distanceKm} onChangeText={setDistanceKm} keyboardType="numeric" /></View>
        <View style={{ flex: 1 }}><Field label="Est. duration (min)" value={estimatedDuration} onChangeText={setEstimatedDuration} keyboardType="numeric" /></View>
      </View>
    </FormModal>
  );
}

function FormModal({
  title, onClose, onSave, loading, children,
}: { title: string; onClose: () => void; onSave: () => void; loading: boolean; children: any }) {
  return (
    <Modal visible animationType="slide" presentationStyle="formSheet" onRequestClose={onClose}>
      <SheetBody>
        <View style={s.modalHeader}>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}><X size={24} color={colors.gray600} /></Pressable>
          <Text style={s.modalTitle}>{title}</Text>
          <Pressable onPress={onSave} disabled={loading} accessibilityRole="button" accessibilityLabel="Save" accessibilityState={{ disabled: loading, busy: loading }}>
            {loading ? <ActivityIndicator color={colors.brand600} /> : <Text style={s.postBtn}>Save</Text>}
          </Pressable>
        </View>
        <FormScroll contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
          {children}
        </FormScroll>
      </SheetBody>
    </Modal>
  );
}

function Field({ label, ...rest }: any) {
  return (
    <View>
      <Text style={s.fieldLabel}>{label}</Text>
      <TextInput accessibilityLabel={label} {...rest} placeholderTextColor={colors.gray400} style={s.input} />
    </View>
  );
}

function PickerRow({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <View>
      <Text style={s.fieldLabel}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {options.map(opt => (
          <Pressable key={opt} accessibilityRole="button" accessibilityState={{ selected: value === opt }} onPress={() => onChange(opt)} style={[s.pickerChip, value === opt && s.pickerChipActive]}>
            <Text style={[s.pickerText, value === opt && s.pickerTextActive]}>{opt}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  statLabel: { fontSize: fontSize.xs, color: colors.gray500 },
  statValue: { fontSize: fontSize.xl, fontWeight: '700', color: colors.gray900, marginTop: 2 },
  iconBox: { width: 44, height: 44, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  name: { fontSize: fontSize.sm, fontWeight: '700', color: colors.gray900 },
  meta: { fontSize: fontSize.xs, color: colors.gray500, marginTop: 2 },

  tabRow: { flexDirection: 'row', backgroundColor: colors.white, borderRadius: radius.xl, padding: 4, borderWidth: 1, borderColor: colors.gray100, marginBottom: spacing.md },
  tab: { flex: 1, paddingVertical: 8, borderRadius: radius.lg, alignItems: 'center' },
  tabActive: { backgroundColor: colors.brand50 },
  tabText: { fontSize: fontSize.sm, color: colors.gray500, fontWeight: '600', textTransform: 'capitalize' },
  tabTextActive: { color: colors.brand600 },

  fab: {
    position: 'absolute', bottom: 24, right: 24,
    width: 56, height: 56, borderRadius: 28,
    backgroundColor: colors.brand500, alignItems: 'center', justifyContent: 'center',
    shadowColor: colors.brand500, shadowOpacity: 0.4, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },

  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.gray100, backgroundColor: colors.white },
  modalTitle: { fontSize: fontSize.base, fontWeight: '700', color: colors.gray900 },
  postBtn: { color: colors.brand600, fontWeight: '700', fontSize: fontSize.base },

  fieldLabel: { fontSize: 11, fontWeight: '700', color: colors.gray600, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  input: {
    backgroundColor: colors.white, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.gray200,
    paddingHorizontal: spacing.md, paddingVertical: 12, fontSize: fontSize.sm, color: colors.gray900,
  },

  pickerChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.gray200 },
  pickerChipActive: { backgroundColor: colors.brand50, borderColor: colors.brand500 },
  pickerText: { fontSize: fontSize.xs, color: colors.gray600, fontWeight: '600' },
  pickerTextActive: { color: colors.brand700 },
});
