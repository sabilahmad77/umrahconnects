'use client';

import { useState } from 'react';
import { Star } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, Button, Dialog } from '@/components/ui/system';
import { sellerLabel } from '@/components/marketplace/listing-rules';
import { useRateSeller } from '@/hooks/use-marketplace';
import { apiErrorMessage } from '@/lib/api-error';
import { cn } from '@/lib/utils';

export const SCORES = [
  { value: 1, label: 'Poor' },
  { value: 2, label: 'Fair' },
  { value: 3, label: 'Good' },
  { value: 4, label: 'Very good' },
  { value: 5, label: 'Excellent' },
] as const;

/** The server takes a rating only for the customer's own completed booking. */
export function mayRateSeller(b: { status?: string; listing?: { vendorId?: string } | null }): boolean {
  return b.status === 'COMPLETED' && !!b.listing?.vendorId;
}

export function RateSellerDialog({ booking, onClose }: { booking: any; onClose: () => void }) {
  const rate = useRateSeller();
  const [score, setScore] = useState<number | null>(booking.rating?.score ?? null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!score || rate.isPending) return;
    setError(null);
    try {
      await rate.mutateAsync({ vendorId: booking.listing.vendorId, bookingId: booking.id, rating: score });
      toast.success('Your rating was saved');
      onClose();
    } catch (e) {
      setError(apiErrorMessage(e, 'Your rating could not be saved.'));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !rate.isPending) onClose();
      }}
      title="Rate the seller"
      description={`${sellerLabel(booking.listing.vendor)} · ${booking.listing.name}`}
    >
      <form onSubmit={submit} className="space-y-4">
        {error && <Alert title="Not saved">{error}</Alert>}
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-gray-900">How was this booking?</legend>
          <div className="space-y-1">
            {SCORES.map(({ value, label }) => (
              <label
                key={value}
                className={cn(
                  'flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm',
                  score === value ? 'border-brand-500 bg-brand-50' : 'border-gray-200',
                )}
              >
                <input
                  type="radio"
                  name="score"
                  value={value}
                  checked={score === value}
                  onChange={() => setScore(value)}
                  className="accent-brand-500 h-4 w-4"
                />
                <span className="flex" aria-hidden="true">
                  {SCORES.map((s) => (
                    <Star
                      key={s.value}
                      className={cn('h-4 w-4', s.value <= value ? 'fill-gold-400 text-gold-400' : 'text-gray-300')}
                    />
                  ))}
                </span>
                <span>
                  {value} out of 5, {label.toLowerCase()}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-xs text-gray-600">
          Everyone sees the seller’s average score. Your name is not shown with it, and you can change your rating later.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={rate.isPending} onClick={onClose}>
            Close
          </Button>
          <Button type="submit" busy={rate.isPending} disabled={!score}>
            Save rating
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
