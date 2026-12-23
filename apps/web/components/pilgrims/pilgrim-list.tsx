'use client';
import { apiErrorMessage } from '@/lib/api-error';
import { Button, EmptyState, Input, ModalSurface, QueryFailure, Select, Textarea } from '@/components/ui/system';


import { useState } from 'react';
import {
  Search, Plus, Download, Users, CheckCircle2, Clock,
  XCircle, Plane, MoreHorizontal, FileText, Eye, Edit, RefreshCw,
  X, Loader2, Trash2, Archive, Undo2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  usePilgrims, usePilgrimStats, useCreatePilgrim, useUpdatePilgrim, useDeletePilgrim,
  useRestorePilgrim, useErasePilgrim,
} from '@/hooks/use-api';
import { cn } from '@/lib/utils';
import { downloadPilgrimsCsv } from '@/hooks/use-pilgrims';
import { useCapabilities } from '@/hooks/use-capabilities';
import { PILGRIM_STATUSES } from '@/lib/statuses';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { plural } from '@/components/social/social-utils';
import { calendarDate, momentDate } from '@/lib/dates';
import { ExpiringNotice } from '@/components/ui/expiring-notice';
import Link from 'next/link';
import { humanize } from '@/components/dashboard/workflow-ui';
import { useOpenFromLink } from '@/hooks/use-open-from-link';

const STATUS_CONFIG: Record<string, { label: string; color: string; dot: string; icon: any }> = {
  LEAD:                { label: 'Lead',          color: 'bg-gray-100 text-gray-600',    dot: 'bg-gray-400',   icon: Clock },
  PROSPECT:            { label: 'Prospect',      color: 'bg-slate-100 text-slate-600',  dot: 'bg-slate-400',  icon: Clock },
  BOOKED:              { label: 'Booked',        color: 'bg-teal-100 text-teal-700',    dot: 'bg-teal-500',   icon: CheckCircle2 },
  DOCUMENTS_PENDING:   { label: 'Documents pending',  color: 'bg-yellow-100 text-yellow-700', dot: 'bg-yellow-500', icon: FileText },
  VISA_PENDING:        { label: 'Visa pending',  color: 'bg-blue-100 text-blue-700',    dot: 'bg-blue-500',   icon: Clock },
  VISA_APPROVED:       { label: 'Visa approved', color: 'bg-green-100 text-green-700',  dot: 'bg-green-500',  icon: CheckCircle2 },
  VISA_REJECTED:       { label: 'Visa rejected', color: 'bg-red-100 text-red-700',      dot: 'bg-red-500',    icon: XCircle },
  TRAVELING:           { label: 'Traveling',     color: 'bg-brand-100 text-brand-700',  dot: 'bg-brand-500',  icon: Plane },
  IN_KINGDOM:          { label: 'In the Kingdom',    color: 'bg-saudi-500/10 text-saudi-600', dot: 'bg-saudi-500', icon: Plane },
  RETURNED:            { label: 'Returned',      color: 'bg-purple-100 text-purple-700', dot: 'bg-purple-500', icon: CheckCircle2 },
  CANCELLED:           { label: 'Cancelled',     color: 'bg-gray-100 text-gray-600',    dot: 'bg-gray-300',   icon: XCircle },
};

const FLAG: Record<string, string> = {
  ID: '🇮🇩', SA: '🇸🇦', PK: '🇵🇰', MY: '🇲🇾', NG: '🇳🇬', TR: '🇹🇷', EG: '🇪🇬',
  BD: '🇧🇩', IN: '🇮🇳', MA: '🇲🇦', IQ: '🇮🇶', SN: '🇸🇳',
};

const FILTERS = ['ALL', 'DOCUMENTS_PENDING', 'VISA_PENDING', 'VISA_APPROVED', 'TRAVELING', 'IN_KINGDOM', 'RETURNED'];

export function PilgrimList({ expiring = false }: { expiring?: boolean }) {
  const { ask, dialog: confirmDialog } = useConfirm();
  // Archiving is a soft delete: the API requires crm:pilgrim:delete, which operator
  // staff do not hold, so the action is not offered to them (A10 DEF-005).
  const { ready, can } = useCapabilities();
  const canArchive = can('crm:pilgrim:delete');
  const canExport = can('crm:pilgrim:export');
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);
  useOpenFromLink(ready, () => setShowCreate(true));
  const [editPilgrim, setEditPilgrim] = useState<any | null>(null);
  const [viewPilgrim, setViewPilgrim] = useState<any | null>(null);

  const { data, isLoading, error, refetch } = usePilgrims({
    page,
    limit: 20,
    search: search || undefined,
    status: statusFilter !== 'ALL' ? statusFilter : undefined,
    archived: archived || undefined,
    expiring: expiring || undefined,
  });
  const { data: stats , error: pilgrimStatsError, refetch: retryPilgrimStats} = usePilgrimStats();
  const createPilgrim = useCreatePilgrim();
  const updatePilgrim = useUpdatePilgrim();
  const deletePilgrim = useDeletePilgrim();
  const restorePilgrim = useRestorePilgrim();
  const erasePilgrim = useErasePilgrim();

  const restore = async (pilgrim: any) => {
    try {
      await restorePilgrim.mutateAsync(pilgrim.id);
      toast.success('Pilgrim restored');
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The pilgrim could not be restored. Try again.'));
    }
  };

  const erase = async (pilgrim: any, name: string) => {
    if (!(await ask({
      title: 'Delete permanently',
      body: `Delete everything held about ${name}: contact details, passport, notes, linked documents, visa case details and uploaded visa files. Invoices keep the name they were issued to. This cannot be undone.`,
      cta: 'Delete permanently',
    }))) return;
    try {
      await erasePilgrim.mutateAsync(pilgrim.id);
      toast.success('Traveler record deleted');
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The record could not be deleted. Try again.'));
    }
  };

  const [exporting, setExporting] = useState(false);
  // The server writes the file, so it holds every match and not only the page on screen.
  const exportAll = async () => {
    setExporting(true);
    try {
      await downloadPilgrimsCsv({ search: search || undefined, status: statusFilter !== 'ALL' ? statusFilter : undefined });
      toast.success(`Exported ${plural(data?.total ?? 0, 'pilgrim')}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The export could not be downloaded.'));
    } finally {
      setExporting(false);
    }
  };

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.ceil(total / 20);

  if (error || pilgrimStatsError) return <QueryFailure error={error || pilgrimStatsError} onRetry={() => { refetch(); retryPilgrimStats(); }} />;
  return (
    <>
    {confirmDialog}
    <div className="space-y-5 pb-6">
      {/* Header — wraps at narrow widths so the actions never push the page (W30). */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900">Pilgrims &amp; CRM</h1>
          <p className="text-sm text-gray-600 mt-0.5">{plural(total, 'pilgrim')} {expiring ? 'with a passport that expires soon' : 'in total'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="quiet" type="button" aria-label="Refresh information" onClick={() => refetch()} className="p-2 border border-gray-200 rounded-xl hover:bg-gray-50 text-gray-600 transition-colors">
            <RefreshCw className="h-4 w-4" />
          </Button>
          {canExport && !archived && !expiring && <Button variant="secondary" type="button"
            onClick={exportAll}
            disabled={exporting || total === 0}
          >
            <Download className="h-4 w-4" />
            {exporting ? 'Exporting…' : 'Export'}
          </Button>}
          <Button type="button"
            onClick={() => setShowCreate(true)}
          >
            <Plus className="h-4 w-4" />
            Add Pilgrim
          </Button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-2xl font-bold text-gray-900">{stats ? (stats.total ?? 0).toLocaleString() : '–'}</p>
          <p className="text-xs font-medium text-gray-600 mt-1">Total pilgrims</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-2xl font-bold text-gray-900">{stats ? (stats.byStatus?.IN_KINGDOM ?? 0).toLocaleString() : '–'}</p>
          <p className="text-xs font-medium text-saudi-600 mt-1">In the Kingdom</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-2xl font-bold text-gray-900">{stats ? (stats.byStatus?.VISA_PENDING ?? 0).toLocaleString() : '–'}</p>
          <p className="text-xs font-medium text-blue-600 mt-1">Visa pending</p>
        </div>
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <p className="text-2xl font-bold text-gray-900">{stats ? (stats.byStatus?.DOCUMENTS_PENDING ?? 0).toLocaleString() : '–'}</p>
          <p className="text-xs font-medium text-yellow-800 mt-1">Documents pending</p>
        </div>
      </div>

      {expiring && <ExpiringNotice list="/pilgrims" />}

      {/* Search + Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex items-center gap-2 bg-white border border-gray-500 rounded-xl px-3 py-2.5 w-full sm:w-80 sm:self-start focus-within:border-brand-300 transition-colors">
          <Search className="h-4 w-4 text-gray-600 shrink-0" />
          <Input aria-label="Search"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search by name, passport, phone..."
            className="text-sm bg-transparent flex-1 outline-none border-0 p-0 min-h-0 placeholder:text-gray-600"
          />
        </div>
        {!expiring && <div className="flex gap-1.5 flex-wrap">
          {FILTERS.map((s) => (
            <Button variant="quiet" type="button"
              key={s}
              aria-pressed={statusFilter === s}
              onClick={() => { setStatusFilter(s); setPage(1); }}
              className={cn(
                'text-xs px-3 py-1.5 rounded-full border transition-all font-medium',
                statusFilter === s
                  ? 'bg-brand-500 text-white border-brand-500 shadow-sm'
                  : 'border-gray-200 text-gray-600 hover:border-gray-300 hover:text-gray-700',
              )}
            >
              {s === 'ALL' ? 'All pilgrims' : STATUS_CONFIG[s]?.label ?? s}
            </Button>
          ))}
          {canArchive && <Button variant="quiet" type="button"
            aria-pressed={archived}
            onClick={() => { setArchived(!archived); setPage(1); }}
            className={cn(
              'text-xs px-3 py-1.5 rounded-full border transition-all font-medium inline-flex items-center gap-1.5',
              archived
                ? 'bg-brand-500 text-white border-brand-500 shadow-sm'
                : 'border-gray-200 text-gray-600 hover:border-gray-300 hover:text-gray-700',
            )}
          >
            <Archive className="h-3 w-3" /> Archived
          </Button>}
        </div>}
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        {isLoading ? (
          <div className="divide-y divide-gray-50">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-5 py-3.5 animate-pulse">
                <div className="w-9 h-9 rounded-xl bg-gray-100" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-32 bg-gray-100 rounded" />
                  <div className="h-3 w-24 bg-gray-100 rounded" />
                </div>
                <div className="h-6 w-20 bg-gray-100 rounded-full" />
              </div>
            ))}
          </div>
        ) : (
          <>
            <div role="region" aria-label="Scrollable records" tabIndex={0} className="max-w-full overflow-x-auto"><table className="w-full">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3">Pilgrim</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3">Status</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3 hidden md:table-cell">Passport</th>
                  <th className="text-left text-xs font-semibold text-gray-600 px-5 py-3 hidden lg:table-cell">Nationality</th>
                  <th className="text-right text-xs font-semibold text-gray-600 px-5 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      {expiring && !search ? (
                        <EmptyState icon={Users} title="No passport expires soon" description="The dates may have been updated since the reminder." />
                      ) : search || statusFilter !== 'ALL' ? (
                        <EmptyState icon={Users} title="No pilgrims match your search or filter" description="Clear the search or choose “All pilgrims”." />
                      ) : archived ? (
                        <EmptyState icon={Users} title="No archived pilgrims" description="Pilgrims you archive are kept here and can be restored." />
                      ) : (
                        <EmptyState
                          icon={Users}
                          title="No pilgrims yet"
                          description="Add the people who travel with you. Their documents, visa and bookings are then kept together."
                          action={<Button onClick={() => setShowCreate(true)}><Plus aria-hidden="true" className="h-4 w-4" /> Add Pilgrim</Button>}
                        />
                      )}
                    </td>
                  </tr>
                ) : items.map((pilgrim: any) => {
                  const name = [pilgrim.firstNameEn, pilgrim.lastNameEn].filter(Boolean).join(' ') || pilgrim.firstNameAr || '—';
                  const cfg = STATUS_CONFIG[pilgrim.status] ?? { label: pilgrim.status, color: 'bg-gray-100 text-gray-600', dot: 'bg-gray-400', icon: Clock };
                  const StatusIcon = cfg.icon;
                  return (
                    <tr key={pilgrim.id} onClick={archived ? undefined : () => { window.location.href = `/pilgrims/${pilgrim.id}`; }} className={cn('hover:bg-gray-50/60 transition-colors', !archived && 'cursor-pointer')}>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center text-xs font-bold shrink-0">
                            {name.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="flex items-center gap-1.5">
                              {archived ? (
                                <span className="text-sm font-semibold text-gray-800">{name}</span>
                              ) : (
                                <Link href={`/pilgrims/${pilgrim.id}`} onClick={(e) => e.stopPropagation()} className="text-sm font-semibold text-gray-800 underline-offset-2 hover:underline">{name}</Link>
                              )}
                              <span className="text-sm">{FLAG[pilgrim.nationality] ?? ''}</span>
                            </div>
                            <p className="text-xs text-gray-600">{pilgrim.phone ?? pilgrim.email ?? '—'}</p>
                            {expiring && <p className="text-xs font-medium text-orange-800">Passport expires {calendarDate(pilgrim.passportExpiry)}</p>}
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <span className={cn('inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium', cfg.color)}>
                          <StatusIcon className="h-3 w-3" />
                          {cfg.label}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 hidden md:table-cell">
                        <p className="text-sm font-mono text-gray-700">{pilgrim.passportNumber ?? '—'}</p>
                        {pilgrim.passportExpiry && (
                          <p className="text-xs text-gray-600">Exp: {calendarDate(pilgrim.passportExpiry)}</p>
                        )}
                      </td>
                      <td className="px-5 py-3.5 hidden lg:table-cell">
                        <p className="text-sm text-gray-700">{pilgrim.nationality ?? '—'}</p>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        {archived ? (
                          <div className="flex items-center justify-end gap-1">
                            <Button busy={restorePilgrim.isPending} variant="quiet" type="button" onClick={() => restore(pilgrim)}
                              title="Restore" aria-label={`Restore ${name}`} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors">
                              <Undo2 className="h-3.5 w-3.5 text-gray-600" />
                            </Button>
                            <Button busy={erasePilgrim.isPending} variant="quiet" type="button" onClick={() => erase(pilgrim, name)}
                              title="Delete permanently" aria-label={`Delete ${name} permanently`} className="p-1.5 hover:bg-red-50 hover:text-red-700 rounded-lg transition-colors">
                              <Trash2 className="h-3.5 w-3.5 text-red-700" />
                            </Button>
                          </div>
                        ) : <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          <Button variant="quiet" type="button"
                            onClick={(e) => { e.stopPropagation(); setViewPilgrim(pilgrim); }}
                            title="View"
                            aria-label={`View ${name}`}
                            className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"
                          >
                            <Eye className="h-3.5 w-3.5 text-gray-600" />
                          </Button>
                          <Button variant="quiet" type="button"
                            onClick={(e) => { e.stopPropagation(); setEditPilgrim(pilgrim); }}
                            title="Edit"
                            aria-label={`Edit ${name}`}
                            className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"
                          >
                            <Edit className="h-3.5 w-3.5 text-gray-600" />
                          </Button>
                          {canArchive && <Button busy={deletePilgrim.isPending} variant="quiet" type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (!(await ask({ title: 'Archive pilgrim', body: `Archive ${pilgrim.firstNameEn ?? 'this pilgrim'}? It moves to the archived list, where you can restore it or delete it permanently.`, cta: 'Archive' }))) return;
                              try {
                                await deletePilgrim.mutateAsync(pilgrim.id);
                                toast.success('Pilgrim archived');
                              } catch (e: any) {
                                toast.error(apiErrorMessage(e, 'The pilgrim could not be archived. Try again.'));
                              }
                            }}
                            title="Archive"
                            aria-label={`Archive ${name}`}
                            className="p-1.5 hover:bg-red-50 hover:text-red-700 rounded-lg transition-colors"
                          >
                            <Archive className="h-3.5 w-3.5 text-gray-600" />
                          </Button>}
                        </div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between px-5 py-3 border-t border-gray-200">
                <p className="text-xs text-gray-600">Page {page} of {totalPages} · {total.toLocaleString()} results</p>
                <div className="flex gap-1.5">
                  <Button variant="secondary" type="button" onClick={() => setPage(Math.max(1, page - 1))} disabled={page === 1}>Prev</Button>
                  <Button variant="secondary" type="button" onClick={() => setPage(page + 1)} disabled={page >= totalPages}>Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {showCreate && (
        <PilgrimFormModal
          mode="create"
          onClose={() => setShowCreate(false)}
          onSubmit={async (dto) => {
            try {
              await createPilgrim.mutateAsync(dto);
              toast.success('Pilgrim added');
              setShowCreate(false);
              refetch();
            } catch (e: any) {
              toast.error(apiErrorMessage(e, 'The pilgrim could not be added. Try again.'));
            }
          }}
          pending={createPilgrim.isPending}
        />
      )}

      {editPilgrim && (
        <PilgrimFormModal
          mode="edit"
          initial={editPilgrim}
          onClose={() => setEditPilgrim(null)}
          onSubmit={async (dto) => {
            try {
              await updatePilgrim.mutateAsync({ id: editPilgrim.id, rowVersion: editPilgrim.rowVersion, ...dto });
              toast.success('Pilgrim updated');
              setEditPilgrim(null);
              refetch();
            } catch (e: any) {
              refetch();
              toast.error(apiErrorMessage(e, 'The changes could not be saved. Try again.'));
            }
          }}
          pending={updatePilgrim.isPending}
        />
      )}

      {viewPilgrim && (
        <PilgrimDetailModal
          pilgrim={viewPilgrim}
          onClose={() => setViewPilgrim(null)}
          onEdit={() => { setEditPilgrim(viewPilgrim); setViewPilgrim(null); }}
        />
      )}
    </div>
    </>
  );
}

// ─── Pilgrim Form Modal (create + edit) ─────────────────────────────────────
const COUNTRIES: { code: string; name: string }[] = [
  { code: 'SA', name: 'Saudi Arabia' },
  { code: 'PK', name: 'Pakistan' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'MY', name: 'Malaysia' },
  { code: 'IN', name: 'India' },
  { code: 'BD', name: 'Bangladesh' },
  { code: 'NG', name: 'Nigeria' },
  { code: 'TR', name: 'Türkiye' },
  { code: 'EG', name: 'Egypt' },
  { code: 'MA', name: 'Morocco' },
  { code: 'IQ', name: 'Iraq' },
  { code: 'SN', name: 'Senegal' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'US', name: 'United States' },
  { code: 'AE', name: 'UAE' },
];

function PilgrimFormModal({
  mode, initial, onClose, onSubmit, pending,
}: {
  mode: 'create' | 'edit';
  initial?: any;
  onClose: () => void;
  onSubmit: (dto: any) => Promise<void>;
  pending: boolean;
}) {
  const [firstName, setFirstName] = useState(initial?.firstNameEn ?? '');
  const [lastName, setLastName]   = useState(initial?.lastNameEn ?? '');
  const [email, setEmail]         = useState(initial?.email ?? '');
  const [phone, setPhone]         = useState(initial?.phone ?? '');
  const [nationality, setNationality] = useState(initial?.nationality?.trim() ?? '');
  const [passportNumber, setPassportNumber] = useState(initial?.passportNumber ?? '');
  const [passportExpiry, setPassportExpiry] = useState(
    initial?.passportExpiry ? new Date(initial.passportExpiry).toISOString().slice(0, 10) : ''
  );
  const [dateOfBirth, setDateOfBirth] = useState(
    initial?.dateOfBirth ? new Date(initial.dateOfBirth).toISOString().slice(0, 10) : ''
  );
  const [gender, setGender]       = useState(initial?.gender ?? '');
  const [status, setStatus]       = useState(initial?.status ?? 'LEAD');
  const [notes, setNotes]         = useState(initial?.notes ?? '');

  const submit = async () => {
    if (!firstName.trim() || !lastName.trim()) return;
    // Editing: a blank field clears the saved value. Adding: it is simply not given.
    const blank = mode === 'edit' ? null : undefined;
    await onSubmit({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.trim() || blank,
      phone: phone.trim() || blank,
      nationality: nationality || blank,
      passportNumber: passportNumber.trim() || blank,
      passportExpiry: passportExpiry ? new Date(passportExpiry).toISOString() : blank,
      dateOfBirth: dateOfBirth ? new Date(dateOfBirth).toISOString() : blank,
      gender: gender || blank,
      status,
      notes: notes.trim() || blank,
    });
  };

  return (
    <ModalSurface title={mode === 'create' ? 'Add pilgrim' : 'Edit pilgrim'} onClose={onClose}   >
      <div className="bg-white rounded-xl w-full max-w-2xl p-6 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold text-gray-900">{mode === 'create' ? 'Add pilgrim' : 'Edit pilgrim'}</h2>
          <Button variant="quiet" type="button" aria-label="Close dialog" onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg"><X className="h-4 w-4 text-gray-600" /></Button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First name *">
            <Input aria-label="First Name" autoFocus value={firstName} onChange={(e) => setFirstName(e.target.value)} className={inputCls} placeholder="Ahmed" />
          </Field>
          <Field label="Last name *">
            <Input aria-label="Last Name" value={lastName} onChange={(e) => setLastName(e.target.value)} className={inputCls} placeholder="Al-Faisal" />
          </Field>
          <Field label="Email">
            <Input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} placeholder="ahmed@example.com" />
          </Field>
          <Field label="Phone">
            <Input aria-label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} placeholder="+966 5..." />
          </Field>
          <Field label="Nationality">
            <Select aria-label="Nationality" value={nationality} onChange={(e) => setNationality(e.target.value)} className={inputCls}>
              <option value="">Not given</option>
              {nationality && !COUNTRIES.some((c) => c.code === nationality) && <option value={nationality}>{nationality}</option>}
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
            </Select>
          </Field>
          <Field label="Gender">
            <Select aria-label="Gender" value={gender} onChange={(e) => setGender(e.target.value)} className={inputCls}>
              <option value="">Not given</option>
              <option value="MALE">Male</option>
              <option value="FEMALE">Female</option>
            </Select>
          </Field>
          <Field label="Passport number">
            <Input aria-label="Passport Number" value={passportNumber} onChange={(e) => setPassportNumber(e.target.value)} className={inputCls} placeholder="A12345678" />
          </Field>
          <Field label="Passport expiry">
            <Input aria-label="Passport Expiry" type="date" value={passportExpiry} onChange={(e) => setPassportExpiry(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Date of birth">
            <Input aria-label="Date Of Birth" type="date" value={dateOfBirth} onChange={(e) => setDateOfBirth(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Status">
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls}>
              {PILGRIM_STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
            </Select>
          </Field>
          <div className="col-span-2">
            <Field label="Notes">
              <Textarea aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputCls + ' resize-none'} placeholder="Internal notes about this pilgrim…" />
            </Field>
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" type="button" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="button"
            onClick={submit}
            disabled={pending || !firstName.trim() || !lastName.trim()}
          >
            {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {mode === 'create' ? 'Add pilgrim' : 'Save changes'}
          </Button>
        </div>
      </div>
    </ModalSurface>
  );
}

function PilgrimDetailModal({ pilgrim, onClose, onEdit }: { pilgrim: any; onClose: () => void; onEdit: () => void }) {
  const fullName = `${pilgrim.firstNameEn ?? ''} ${pilgrim.lastNameEn ?? ''}`.trim() || '—';
  return (
    <ModalSurface title={fullName} onClose={onClose}   >
      <div className="bg-white rounded-xl w-full max-w-xl p-6 shadow-xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-gray-900">{fullName}</h2>
            <p className="text-xs text-gray-600 mt-0.5">{humanize(pilgrim.status)} · {pilgrim.nationality ?? '—'}</p>
          </div>
          <Button variant="quiet" type="button" aria-label="Close dialog" onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg"><X className="h-4 w-4 text-gray-600" /></Button>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <Detail label="Email" value={pilgrim.email} />
          <Detail label="Phone" value={pilgrim.phone} />
          <Detail label="Passport" value={pilgrim.passportNumber} mono />
          <Detail label="Passport expiry" value={pilgrim.passportExpiry ? calendarDate(pilgrim.passportExpiry) : null} />
          <Detail label="Date of birth" value={pilgrim.dateOfBirth ? calendarDate(pilgrim.dateOfBirth) : null} />
          <Detail label="Gender" value={humanize(pilgrim.gender)} />
          <Detail label="Family group" value={pilgrim.familyGroup?.name} />
          <Detail label="Created" value={pilgrim.createdAt ? momentDate(pilgrim.createdAt) : null} />
          {pilgrim.notes && (
            <div className="col-span-2 mt-2 pt-3 border-t border-gray-200">
              <p className="text-xs font-bold text-gray-600 uppercase tracking-wide">Notes</p>
              <p className="text-sm text-gray-700 mt-1 whitespace-pre-line">{pilgrim.notes}</p>
            </div>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 mt-5">
          <Button variant="secondary" type="button" onClick={onClose}>Close</Button>
          <Button variant="secondary" type="button" onClick={onEdit}>Edit</Button>
          <Link href={`/pilgrims/${pilgrim.id}`} className="uc-button uc-button-primary">Open full page</Link>
        </div>
      </div>
    </ModalSurface>
  );
}

const inputCls = 'w-full text-sm px-3 py-2.5 border border-gray-500 rounded-lg focus:border-brand-400 focus:ring-2 focus:ring-brand-100 outline-none bg-white';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-gray-600 mb-1">{label}</span>
      {children}
    </label>
  );
}
function Detail({ label, value, mono }: { label: string; value?: string | null; mono?: boolean }) {
  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-wide text-gray-600">{label}</p>
      <p className={cn('text-gray-800 mt-0.5', mono && 'font-mono')}>{value || '—'}</p>
    </div>
  );
}
