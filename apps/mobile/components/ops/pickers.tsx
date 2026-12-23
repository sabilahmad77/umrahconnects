import { RecordPicker } from '@/components/RecordPicker';
import { countLabel } from '@/lib/pure/lists';
import { humanize } from '@/lib/pure/documents';
import { driverUsable, groupPlacesLeft, groupTakesPeople, leftText, routeBookable, seatsLeft, VEHICLE_TYPES, vehicleUsable } from '@/lib/pure/operations';

interface PickProps { value: any | null; onChange: (item: any | null) => void; disabled?: boolean; label?: string }

export const travelerName = (p: any) => [p?.firstNameEn, p?.lastNameEn].filter(Boolean).join(' ') || p?.firstNameAr || 'Unnamed traveler';
export const driverName = (d: any) => [d?.firstName, d?.lastName].filter(Boolean).join(' ') || 'Unnamed driver';

export const VehiclePicker = (p: PickProps) => (
  <RecordPicker {...p} label={p.label ?? 'Vehicle'} path="/transport/vehicles" searchable usable={vehicleUsable} placeholder="Choose a vehicle…" empty="No vehicles yet"
    describe={(v) => ({ title: v.plateNumber ?? 'Vehicle', detail: [VEHICLE_TYPES[v.type] ?? (v.type ? humanize(v.type) : null), v.capacity ? countLabel(v.capacity, 'seat') : null].filter(Boolean).join(' · ') })} />
);

export const DriverPicker = (p: PickProps) => (
  <RecordPicker {...p} label={p.label ?? 'Driver'} path="/transport/drivers" searchable usable={driverUsable} noneLabel="No driver yet" empty="No drivers yet"
    describe={(d) => ({ title: driverName(d), detail: [d.phone, d.status ? humanize(d.status) : null].filter(Boolean).join(' · ') })} />
);

export const RoutePicker = (p: PickProps) => (
  <RecordPicker {...p} label={p.label ?? 'Route'} path="/transport/routes" searchable usable={routeBookable} noneLabel="Private transfer (no route)" empty="No routes open for booking"
    describe={(r) => {
      const left = seatsLeft(r);
      return { title: r.name ?? 'Route', detail: [[r.originCity, r.destCity].filter(Boolean).join(' to '), leftText(left, 'seat')].filter(Boolean).join(' · ') };
    }} />
);

export const TravelerPicker = (p: PickProps & { exclude?: string[] }) => (
  <RecordPicker {...p} label={p.label ?? 'Traveler'} path="/pilgrims" searchable usable={(t) => !p.exclude?.includes(t.id)} placeholder="Choose a traveler…" empty="No travelers yet"
    describe={(t) => ({ title: travelerName(t), detail: t.passportNumber ?? 'No passport recorded' })} />
);

export const GroupPicker = (p: PickProps) => (
  <RecordPicker {...p} label={p.label ?? 'Group'} path="/groups" searchable usable={groupTakesPeople} noneLabel="No group" empty="No groups open for people"
    describe={(g) => ({ title: g.name ?? 'Group', detail: [g.status ? humanize(g.status) : null, leftText(groupPlacesLeft(g), 'place')].filter(Boolean).join(' · ') || undefined })} />
);

export const HotelPicker = (p: PickProps) => (
  <RecordPicker {...p} label={p.label ?? 'Hotel'} path="/hotels" searchable usable={(h) => !h.isShared && h.status !== 'INACTIVE'} placeholder="Choose a hotel…" empty="No active hotel of yours yet"
    describe={(h) => ({ title: h.name ?? 'Hotel', detail: h.city ?? undefined })} />
);
