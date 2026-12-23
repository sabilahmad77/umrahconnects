'use client';
import { LinkedStatBlock as KPI, CountTile as Tile } from '@/components/ui/system';
import { Button , QueryFailure } from '@/components/ui/system';

import Link from 'next/link';
import { RouteLink } from '@/components/layout/route-link';
import {
  Hotel, BedDouble, DoorOpen, Percent, Wallet, CalendarCheck2,
  CalendarX2, Store, MessageSquare, RefreshCw, Plus, ArrowRight, Loader2,
  AlertCircle, Wrench,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useHotelOwnerStats } from '@/hooks/use-hotels';
import { useCapabilities } from '@/hooks/use-capabilities';
import { OtherBookedValue } from '@/components/finance/other-currencies';
import { sar } from '@/components/dashboard/workflow-ui';
import { calendarDate } from '@/lib/dates';
import { GettingStarted } from '@/components/dashboard/getting-started';
import { withNewForm } from '@/hooks/use-open-from-link';

export function HotelDashboard() {
  const { data: stats, isLoading, error, refetch } = useHotelOwnerStats();
  const { can } = useCapabilities();
  const canManage = can('hotel:allotment:manage');
  const canFinance = can('finance:invoice:read');
  const canMarketplace = can('marketplace:listing:read');

  if (error) return <QueryFailure error={error} onRetry={() => { refetch(); }} />;
  return (
    <div className="space-y-5 pb-10">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Hotel operations</h1>
          <p className="text-sm text-gray-600 mt-0.5">Your hotels, rooms, occupancy, bookings and payments — from the records themselves</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="quiet" type="button" aria-label="Refresh dashboard" onClick={() => refetch()} className="p-2 border border-gray-200 rounded-xl hover:bg-gray-50 text-gray-600">
            <RefreshCw className={cn('h-4 w-4', isLoading && 'animate-spin')} />
          </Button>
          {canManage && (
            <Link href={withNewForm('/hotels')} className="uc-button uc-button-primary">
              <Plus className="h-4 w-4" /> Add hotel
            </Link>
          )}
        </div>
      </div>

      {isLoading || !stats ? (
        <div className="flex items-center justify-center py-12 text-gray-600 text-sm">
          <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading dashboard…
        </div>
      ) : (
        <>
          {canManage && (!stats.hotels.total || !stats.rooms.total) ? (
            <GettingStarted
              title="Set up your hotel"
              steps={[
                { title: 'Add your hotel', detail: 'Its name, city and distance to the Haram.', href: withNewForm('/hotels'), done: stats.hotels.total > 0 },
                { title: 'Add its rooms', detail: 'Open the hotel and add room types, then rooms.', href: '/hotels', done: stats.rooms.total > 0 },
                ...(canMarketplace ? [{ title: 'Publish a listing', detail: 'Travelers and agencies find it in the Marketplace.', href: '/marketplace?tab=mine', done: stats.marketplace.activeListings > 0 }] : []),
                { title: 'Invite your colleagues', detail: 'Each person signs in with their own account.', href: '/team' },
              ]}
            />
          ) : <section className="border-l-4 border-brand-500 bg-white p-5"><h2 className="text-base font-semibold text-gray-900">Arrivals and reservation requests</h2><p className="mt-2 text-sm text-gray-600">Review pending reservations and coordinate upcoming check-ins before updating inventory.</p><Link href="/hotel-bookings" className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-brand-700">Open hotel bookings</Link></section>}
          {/* Hero KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <KPI label="Own hotels" value={stats.hotels.total} sub={`${stats.hotels.active} active`} icon={Hotel} color="bg-yellow-50 text-yellow-700" href="/hotels" />
            <KPI label="Rooms in service" value={stats.rooms.total} sub={`${stats.rooms.roomTypes} room types`} icon={BedDouble} color="bg-brand-50 text-brand-700" href="/hotels" />
            <KPI label="Occupied now" value={`${stats.occupancyRate}%`} sub={`${stats.rooms.booked} guests checked in`} icon={Percent} color="bg-purple-50 text-purple-700" href="/hotel-bookings" />
            <KPI label="Bookings" value={stats.bookings.total} sub={`${stats.bookings.pending} pending`} icon={CalendarCheck2} color="bg-blue-50 text-blue-700" href="/hotel-bookings" />
          </div>

          {/* Room status tiles */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Tile label="Available rooms" value={stats.rooms.available} dot="bg-green-500" />
            <Tile label="Occupied rooms" value={stats.rooms.booked} dot="bg-blue-500" />
            <Tile label="Maintenance" value={stats.rooms.maintenance} dot="bg-yellow-500" />
            <Tile label="Pending requests" value={stats.bookings.pending} dot="bg-orange-500" />
            <Tile label="Checked-in" value={stats.bookings.checkedIn} dot="bg-purple-500" />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Revenue */}
            <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
              <h3 className="text-sm font-bold text-gray-900 inline-flex items-center gap-2">
                <Wallet className="h-4 w-4 text-brand-600" /> Booked value
              </h3>
              <div>
                <p className="text-2xl font-bold text-gray-900">{sar(stats.bookedValue.amountCents, stats.bookedValue.currency)}</p>
                <p className="text-xs text-gray-600 mt-1">{stats.bookedValue.count} booking{stats.bookedValue.count === 1 ? '' : 's'} in {stats.bookedValue.currency}, cancelled ones excluded</p>
                <OtherBookedValue others={stats.otherBookedValue} />
              </div>
              <p className="text-xs text-gray-600">Bookings do not track payments: guests are billed with invoices in Finance, where the money is recorded.</p>
              {canFinance && (
                <Link href="/finance" className="text-xs text-brand-500 font-medium hover:underline inline-flex items-center gap-1">
                  Go to finance <ArrowRight className="h-3 w-3" />
                </Link>
              )}
            </div>

            {/* Upcoming check-ins */}
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <h3 className="text-sm font-bold text-gray-900 mb-3 inline-flex items-center gap-2">
                <CalendarCheck2 className="h-4 w-4 text-green-800" /> Upcoming check-ins
              </h3>
              {(stats.upcomingCheckIns ?? []).length === 0 ? (
                <p className="text-xs text-gray-600">No check-ins in the next 7 days</p>
              ) : (
                <ul className="space-y-2">
                  {stats.upcomingCheckIns.slice(0, 5).map((c: any) => (
                    <li key={c.id} className="flex items-center justify-between text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-gray-900 truncate">{c.guestName}</p>
                        <p className="text-xs text-gray-600 truncate">{c.hotel ?? ''}</p>
                      </div>
                      <span className="text-xs text-gray-600 shrink-0">{calendarDate(c.checkIn)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Upcoming check-outs */}
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <h3 className="text-sm font-bold text-gray-900 mb-3 inline-flex items-center gap-2">
                <CalendarX2 className="h-4 w-4 text-orange-800" /> Upcoming check-outs
              </h3>
              {(stats.upcomingCheckOuts ?? []).length === 0 ? (
                <p className="text-xs text-gray-600">No check-outs in the next 7 days</p>
              ) : (
                <ul className="space-y-2">
                  {stats.upcomingCheckOuts.slice(0, 5).map((c: any) => (
                    <li key={c.id} className="flex items-center justify-between text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-gray-900 truncate">{c.guestName}</p>
                        <p className="text-xs text-gray-600 truncate">{c.hotel ?? ''}</p>
                      </div>
                      <span className="text-xs text-gray-600 shrink-0">{calendarDate(c.checkOut)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Marketplace */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <h3 className="text-sm font-bold text-gray-900 mb-2 inline-flex items-center gap-2">
                <Store className="h-4 w-4 text-purple-600" /> Marketplace
              </h3>
              <p className="text-2xl font-bold text-gray-900">{stats.marketplace.activeListings}</p>
              <p className="text-xs text-gray-600">Active listings</p>
              {canMarketplace && (
                <Link href="/marketplace" className="text-xs text-brand-500 font-medium hover:underline inline-flex items-center gap-1 mt-3">
                  Manage listings <ArrowRight className="h-3 w-3" />
                </Link>
              )}
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-5 lg:col-span-2">
              <h3 className="text-sm font-bold text-gray-900 mb-3 inline-flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-blue-600" /> Recent inquiries
              </h3>
              {(stats.marketplace.recentInquiries ?? []).length === 0 ? (
                <p className="text-xs text-gray-600">No inquiries yet</p>
              ) : (
                <ul className="space-y-2">
                  {stats.marketplace.recentInquiries.map((i: any) => (
                    <li key={i.id} className="flex items-center justify-between text-xs border-b border-gray-50 pb-2 last:border-0">
                      <div className="min-w-0">
                        <p className="font-medium text-gray-900 truncate">{i.fromName ?? 'Customer'}</p>
                        <p className="text-xs text-gray-600 truncate">{i.listingName ?? ''}</p>
                      </div>
                      <span className={cn('text-xs font-medium px-2 py-0.5 rounded-full',
                        i.status === 'NEW' ? 'bg-blue-50 text-blue-600' :
                        i.status === 'RESPONDED' ? 'bg-green-50 text-green-700' :
                        'bg-gray-100 text-gray-600')}>{i.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Quick navigation */}
          <div className="bg-white rounded-xl border border-gray-200 p-5">
            <h3 className="text-sm font-bold text-gray-900 mb-3">Quick navigation</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <QuickAction href="/hotels" label="Hotels & rooms" icon={Hotel} bg="bg-yellow-50 text-yellow-800" />
              <QuickAction href="/hotel-bookings" label="Bookings" icon={CalendarCheck2} bg="bg-blue-50 text-blue-600" />
              {canMarketplace && <QuickAction href="/marketplace" label="Marketplace" icon={Store} bg="bg-purple-50 text-purple-600" />}
              {canFinance && <QuickAction href="/finance" label="Finance" icon={Wallet} bg="bg-green-50 text-green-800" />}
              <QuickAction href="/social" label="Social Hub" icon={MessageSquare} bg="bg-pink-50 text-pink-600" />
              <QuickAction href="/connections" label="Connections" icon={DoorOpen} bg="bg-blue-50 text-blue-700" />
              <QuickAction href="/settings" label="Settings" icon={Wrench} bg="bg-gray-50 text-gray-700" />
            </div>
          </div>
        </>
      )}
    </div>
  );
}





function QuickAction({ href, label, icon: Icon, bg }: { href: string; label: string; icon: any; bg: string }) {
  return (
    <RouteLink href={href} className="group flex flex-col items-center text-center bg-white border border-gray-200 rounded-xl p-3 hover:border-brand-200 hover:shadow-sm transition-all">
      <div className={cn('w-10 h-10 rounded-xl flex items-center justify-center mb-2', bg)}>
        <Icon className="h-5 w-5" />
      </div>
      <p className="text-xs font-medium text-gray-700 group-hover:text-brand-700">{label}</p>
    </RouteLink>
  );
}
