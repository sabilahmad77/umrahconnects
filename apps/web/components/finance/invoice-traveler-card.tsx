'use client';

import { useState } from 'react';
import { Eye } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Select } from '@/components/ui/system';
import { useInvoiceTraveler, useUpdateInvoice, type InvoiceTraveler } from '@/hooks/use-finance';
import { apiErrorMessage } from '@/lib/api-error';

/** Which traveler sees this invoice in their own account, and the choice of one for a booking with several. */
export function InvoiceTravelerCard({ inv, canEdit }: { inv: any; canEdit: boolean }) {
  const { data, error } = useInvoiceTraveler(inv.id);
  const update = useUpdateInvoice();
  const [picked, setPicked] = useState<string | null>(null);
  const saved = data?.chosen ? (data.traveler?.id ?? '') : '';
  const value = picked ?? saved;

  const save = async () => {
    try {
      await update.mutateAsync({ id: inv.id, pilgrimId: value || null, rowVersion: inv.rowVersion });
      setPicked(null);
      toast.success(value ? 'Traveler chosen' : 'Choice removed');
    } catch (e) {
      toast.error(apiErrorMessage(e, 'The traveler could not be saved.'));
    }
  };

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5">
      <h2 className="mb-2 inline-flex items-center gap-1 text-xs font-semibold text-gray-600">
        <Eye aria-hidden="true" className="h-3.5 w-3.5" /> Traveler who sees this invoice
      </h2>
      {error ? <p role="alert" className="text-xs text-red-700">{apiErrorMessage(error, 'This could not be loaded.')}</p>
        : !data ? <p className="text-xs text-gray-600">Loading…</p> : (
          <div className="space-y-3">
            <p className="text-xs text-gray-700">{travelerNote(data, String(inv.status))}</p>
            {canEdit && data.choices.length > 0 && (data.choices.length > 1 || data.chosen || !data.traveler) && (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-gray-600">
                  Choose the traveler
                  <Select className="mt-1" value={value} disabled={update.isPending} onChange={(e) => setPicked(e.target.value)}>
                    <option value="">{data.choices.length > 1 || !data.traveler ? 'Nobody chosen' : 'Not chosen by hand'}</option>
                    {data.choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </Select>
                </label>
                <p className="text-xs text-gray-600">They see the amounts and lines, never your notes. A traveler with a linked account is told once, in the app and by email, when the invoice is issued.</p>
                {value !== saved && <Button busy={update.isPending} onClick={() => { void save(); }}>Save traveler</Button>}
              </div>
            )}
          </div>
        )}
    </div>
  );
}

/** Pure: what staff read about it. */
export function travelerNote(t: InvoiceTraveler, status: string): string {
  if (!t.traveler) {
    return t.choices.length
      ? 'No traveler sees it. The booking is for more than one person or was sold through a sub-agent, so choose who it is for.'
      : 'No traveler sees it, because no traveler is tied to it.';
  }
  if (!t.linked) return `It is for ${t.traveler.name}, who has not linked an account yet. Invite them from their traveler record.`;
  if (t.visible) return `${t.traveler.name} sees it in their own account.`;
  if (status === 'DRAFT') return `${t.traveler.name} will see it once it is issued.`;
  return `${t.traveler.name} does not see it, because it is ${status.toLowerCase()}.`;
}
