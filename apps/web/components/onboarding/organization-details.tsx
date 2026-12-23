'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Alert, Button, Card, Input, LoadingState, QueryFailure, Select } from '@/components/ui/system';
import { ConfirmDialog, type ConfirmSpec } from '@/components/ui/confirm-dialog';
import { useAuthContext } from '@/components/providers/auth-provider';
import { useCapabilities } from '@/hooks/use-capabilities';
import { apiClient } from '@/lib/api';
import { apiErrorMessage } from '@/lib/api-error';
import { loadSessionUser } from '@/lib/session';
import { KycUploadField, useKycUploads } from './kyc-upload';
import type { KycRecord } from './kyc-panel';
import {
  countryName, COUNTRY_CODES, detailsForm, detailsPayload, detailsProblem, detailText, PHONE_PATTERN, REGISTRY_SOURCES,
  REVIEWED_DETAILS, submissionState, type DetailChanges, type DetailsForm, type ReviewedDetail,
} from './organization-rules';

type Organization = Partial<Record<ReviewedDetail, string | null>> & {
  email?: string | null;
  phone?: string | null;
  website?: string | null;
};

/** What a change replaces and with what, one line per detail. */
export function DetailChangeList({ changes }: { changes: DetailChanges }) {
  return (
    <dl className="mt-2 space-y-1.5 text-sm">
      {REVIEWED_DETAILS.filter(({ field }) => changes[field]).map(({ field, label }) => (
        <div key={field} className="break-words">
          <dt className="inline font-semibold">{label}: </dt>
          <dd className="inline">
            from “{detailText(field, changes[field]!.from)}” to <strong>“{detailText(field, changes[field]!.to)}”</strong>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The organization's own details. Contact details change at once. Verified details are edited
 * directly only before the first review; once approved, a change is sent for review with a
 * document and the approved details stay in use until the platform decides.
 */
export function OrganizationDetails({ history, onChanged }: { history?: KycRecord[]; onChanged?: () => void }) {
  const { user, setUser } = useAuthContext();
  const { can } = useCapabilities();
  const queryClient = useQueryClient();
  const key = ['organization', 'profile', user?.tenantId];
  const profile = useQuery({
    // The newest decision is part of the key: an approved change is read again, not served from cache.
    queryKey: [...key, history?.[0]?.id, history?.[0]?.updatedAt],
    queryFn: async () => (await apiClient.get('/tenants/me')).data.data as Organization,
  });
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null);

  const needsReview = user?.tenantStatus === 'ACTIVE';
  const canEdit = can('core:tenant:update');
  const requests = (history ?? []).filter((record) => record.requestedChanges);
  const pending = requests.find((record) => submissionState(record) === 'pending');
  const refused = !pending && requests[0] && submissionState(requests[0]) === 'rejected' ? requests[0] : undefined;

  const changed = async () => {
    await queryClient.invalidateQueries({ queryKey: key });
    onChanged?.();
  };

  if (profile.error) return <QueryFailure error={profile.error} onRetry={() => void profile.refetch()} />;
  if (!profile.data) return <LoadingState label="Loading organization details…" />;
  const organization = profile.data;

  return (
    <>
      <Card>
        <h2 className="text-lg font-semibold">Organization details</h2>
        {needsReview && (
          <p className="mt-2 text-sm text-gray-600">Umrah Connect checked these details. Changing them needs a new review.</p>
        )}
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          {REVIEWED_DETAILS.map(({ field, label }) => (
            <div key={field}>
              <dt className="text-xs font-medium text-gray-600">{label}</dt>
              <dd className="mt-1 break-words text-sm">{detailText(field, organization[field])}</dd>
            </div>
          ))}
        </dl>

        {pending && (
          <div className="mt-5 space-y-3">
            <Alert tone="info" title="A change is waiting for review">
              <p>The details above stay in use until Umrah Connect approves it.</p>
              <DetailChangeList changes={pending.requestedChanges!} />
            </Alert>
            {canEdit && (
              <Button
                variant="secondary"
                onClick={() =>
                  setConfirm({
                    title: 'Withdraw this change?',
                    body: 'It will not be reviewed. Your approved details stay as they are, and you can send another change.',
                    cta: 'Withdraw change',
                    onConfirm: async () => {
                      await apiClient.delete(`/tenants/me/changes/${pending.id}`);
                      toast.success('The change was withdrawn.');
                      await changed();
                    },
                  })
                }
              >
                Withdraw change
              </Button>
            )}
          </div>
        )}
        {refused && !editing && (
          <div className="mt-5">
            <Alert title="Your last change was not approved">
              <p className="whitespace-pre-line">{refused.rejectionReason}</p>
            </Alert>
          </div>
        )}
        {canEdit && !pending && !editing && (
          <Button variant="secondary" className="mt-5" onClick={() => setEditing(true)}>
            {needsReview ? 'Change these details' : 'Edit these details'}
          </Button>
        )}
        {canEdit && !pending && editing && (
          <DetailsEditor
            organization={organization}
            needsReview={needsReview}
            onConfirm={setConfirm}
            onCancel={() => setEditing(false)}
            onSaved={async () => {
              setEditing(false);
              await changed();
              // The header shows the organization's name.
              if (!needsReview) setUser(await loadSessionUser());
            }}
          />
        )}
      </Card>
      {canEdit && <ContactDetails key={profile.dataUpdatedAt} organization={organization} onSaved={changed} />}
      {confirm && <ConfirmDialog spec={confirm} onClose={() => setConfirm(null)} />}
    </>
  );
}

function DetailsEditor({
  organization,
  needsReview,
  onConfirm,
  onCancel,
  onSaved,
}: {
  organization: Organization;
  needsReview: boolean;
  onConfirm: (spec: ConfirmSpec) => void;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const stored = useMemo(() => detailsForm(organization), [organization]);
  const [form, setForm] = useState<DetailsForm>(stored);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const uploads = useKycUploads();
  // A message about missing documents or details is answered by adding or changing one.
  useEffect(() => setError(''), [uploads.queue, form]);
  const countries = useMemo(
    () => COUNTRY_CODES.map((code) => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name)),
    [],
  );

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving.current) return;
    setError('');
    const body = detailsPayload(stored, form);
    const problem =
      detailsProblem(form) ??
      (Object.keys(body).length ? null : 'Nothing was changed yet.') ??
      (needsReview && uploads.uploading ? 'Wait for the uploads to finish.' : null) ??
      (needsReview && !uploads.uploaded.length ? 'Upload at least one document that supports the change.' : null);
    if (problem) {
      setError(problem);
      return;
    }
    if (needsReview) {
      onConfirm({
        title: 'Send this change for review?',
        body:
          'Until Umrah Connect approves it, travelers and partners keep seeing your approved details. ' +
          'Your bookings, payments and team keep working as usual. You can withdraw the change before it is decided.',
        cta: 'Send for review',
        failureMessage: 'The change could not be sent. Try again.',
        onConfirm: async () => {
          await apiClient.post('/tenants/me/changes', { ...body, documents: uploads.uploaded.map((item) => item.result) });
          toast.success('The change was sent for review.');
          await onSaved();
        },
      });
      return;
    }
    saving.current = true;
    setBusy(true);
    try {
      await apiClient.put('/tenants/me', body);
      toast.success('The organization details were saved.');
      await onSaved();
    } catch (e) {
      setError(apiErrorMessage(e, 'The details could not be saved. Try again.'));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const control = (field: ReviewedDetail) => {
    const props = {
      value: form[field],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        setForm((current) => ({ ...current, [field]: e.target.value })),
    };
    if (field === 'country' || field === 'licenseCountry') {
      return (
        <Select {...props}>
          {field === 'licenseCountry' && <option value="">Not given</option>}
          {countries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </Select>
      );
    }
    if (field === 'regulatorySystem') {
      return (
        <Select {...props}>
          <option value="">Not given</option>
          {REGISTRY_SOURCES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
      );
    }
    if (field === 'licenseExpiry') return <Input type="date" {...props} />;
    return <Input maxLength={field === 'licenseNumber' ? 100 : 255} {...(field === 'nameAr' ? { dir: 'rtl', lang: 'ar' } : {})} {...props} />;
  };

  return (
    <form noValidate onSubmit={submit} className="mt-6 space-y-5 border-t border-gray-200 pt-5">
      {needsReview && (
        <Alert tone="info" title="This change will be reviewed">
          Your approved details stay visible, and your workspace keeps working, until Umrah Connect approves the change.
          Add a document that shows the new details, such as the updated licence.
        </Alert>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        {REVIEWED_DETAILS.map(({ field, label }) => (
          <label key={field} className="block space-y-2 text-sm font-medium">
            <span>{label}</span>
            {control(field)}
          </label>
        ))}
      </div>
      {needsReview && <KycUploadField uploads={uploads} busy={busy} />}
      {error && <Alert title={needsReview ? 'Not sent' : 'Not saved'}>{error}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" busy={busy}>
          {needsReview ? 'Send for review' : 'Save details'}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {needsReview && (
          <p className="text-sm text-gray-600" aria-live="polite">
            {uploads.summary}
          </p>
        )}
      </div>
    </form>
  );
}

/** How to reach the organization: not verified, so it changes at once. */
function ContactDetails({ organization, onSaved }: { organization: Organization; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({
    email: organization.email ?? '',
    phone: organization.phone ?? '',
    website: organization.website ?? '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving.current) return;
    const phone = form.phone.replace(/[\s()-]/g, '');
    if (!form.email.trim()) return setError('Enter the organization’s email address.');
    // A number saved earlier in another format may stay until it is edited.
    const phoneChanged = phone !== (organization.phone ?? '').replace(/[\s()-]/g, '');
    if (phoneChanged && phone && !PHONE_PATTERN.test(phone)) {
      return setError('Use international format for the phone, for example +966501234567.');
    }
    setError('');
    saving.current = true;
    setBusy(true);
    try {
      await apiClient.put('/tenants/me', {
        email: form.email.trim(),
        ...(phoneChanged ? { phone: phone || null } : {}),
        website: form.website.trim() || null,
      });
      toast.success('The contact details were saved.');
      await onSaved();
    } catch (e) {
      setError(apiErrorMessage(e, 'The contact details could not be saved. Try again.'));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <Card>
      <h2 className="text-lg font-semibold">Contact details</h2>
      <p className="mt-2 text-sm text-gray-600">These change as soon as you save them.</p>
      <form noValidate onSubmit={save} className="mt-4 space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          {(
            [
              ['email', 'Organization email', 'email'],
              ['phone', 'Phone', 'tel'],
              ['website', 'Website', 'url'],
            ] as const
          ).map(([field, label, type]) => (
            <label key={field} className="block space-y-2 text-sm font-medium">
              <span>{label}</span>
              <Input
                type={type}
                maxLength={field === 'phone' ? 30 : 255}
                value={form[field]}
                onChange={(e) => setForm((current) => ({ ...current, [field]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        {error && <Alert title="Not saved">{error}</Alert>}
        <Button type="submit" busy={busy}>
          Save contact details
        </Button>
      </form>
    </Card>
  );
}
