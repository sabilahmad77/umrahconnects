'use client';
import { apiErrorMessage } from '@/lib/api-error';
import { Input, Textarea, Select , Button , QueryFailure } from '@/components/ui/system';


import { useEffect, useRef, useState } from 'react';
import {
  Loader2, AlertCircle, Save, User as UserIcon, Image as ImageIcon, Phone, Mail, Globe,
  MapPin, Heart, Calendar, Shield, Camera,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { PHOTO_TYPES, photoProblem } from '@/lib/photo-upload';
import { useUploadImage } from '@/hooks/use-social';
import { useMyProfile, useUpdateMyProfile } from '@/hooks/use-platform';
import { useAuthContext } from '@/components/providers/auth-provider';

const INTEREST_OPTIONS = ['UMRAH', 'HAJJ', 'FAMILY_TRIP', 'SOLO_TRAVEL', 'BUDGET_TRAVEL', 'LUXURY_TRAVEL', 'GROUP_TRAVEL', 'EDUCATION_TRIP', 'PILGRIMAGE'];

/** Picks, uploads or removes one picture. The profile keeps it once it is saved. */
function PhotoField({ name, value, onChange }: { name: 'photo' | 'cover'; value: string; onChange: (url: string) => void }) {
  const input = useRef<HTMLInputElement | null>(null);
  const upload = useUploadImage();
  const pick = async (file: File | undefined) => {
    if (input.current) input.current.value = '';
    if (!file) return;
    const problem = photoProblem(file);
    if (problem) {
      toast.error(problem);
      return;
    }
    try {
      onChange((await upload.mutateAsync(file)).url);
      toast.info(`Save your profile to keep the new ${name}.`);
    } catch (error) {
      toast.error(apiErrorMessage(error, `${file.name} could not be uploaded. Try again.`));
    }
  };
  return (
    <div className="flex flex-wrap gap-2">
      <input
        ref={input}
        type="file"
        accept={PHOTO_TYPES.join(',')}
        className="sr-only"
        tabIndex={-1} // the visible button beside it opens the picker
        aria-label={`Choose a ${name}`}
        onChange={(e) => { void pick(e.target.files?.[0]); }}
      />
      <Button variant="secondary" busy={upload.isPending} onClick={() => input.current?.click()}>
        <Camera aria-hidden="true" className="h-4 w-4" /> {value ? `Change ${name}` : `Add ${name}`}
      </Button>
      {value && <Button variant="secondary" onClick={() => onChange('')}>Remove {name}</Button>}
    </div>
  );
}

export function ProfileView() {
  const { user } = useAuthContext();
  const { data: profile, isLoading, error, refetch } = useMyProfile();
  const update = useUpdateMyProfile();

  const [form, setForm] = useState<any>({
    displayName: '',
    headline: '',
    bio: '',
    avatarUrl: '',
    coverUrl: '',
    phone: '',
    nationality: '',
    city: '',
    travelInterests: [] as string[],
    preferredDateFrom: '',
    preferredDateTo: '',
    profileVisibility: 'PUBLIC',
    contactVisibility: 'CONNECTIONS',
  });

  useEffect(() => {
    if (profile) {
      setForm({
        displayName: profile.displayName ?? '',
        headline: profile.headline ?? '',
        bio: profile.bio ?? '',
        avatarUrl: profile.avatarUrl ?? '',
        coverUrl: profile.coverUrl ?? '',
        phone: profile.phone ?? '',
        nationality: profile.nationality?.trim() ?? '',
        city: profile.city ?? '',
        travelInterests: profile.travelInterests ?? [],
        preferredDateFrom: profile.preferredDateFrom?.slice(0, 10) ?? '',
        preferredDateTo: profile.preferredDateTo?.slice(0, 10) ?? '',
        profileVisibility: profile.profileVisibility ?? 'PUBLIC',
        contactVisibility: profile.contactVisibility ?? 'CONNECTIONS',
      });
    }
  }, [profile]);

  if (error) return <QueryFailure error={error} onRetry={() => { refetch(); }} />;
  if (isLoading) {
    return <div className="flex items-center justify-center py-20 text-gray-600 text-sm"><Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading…</div>;
  }
  if (error || !profile) {
    return <div className="py-20 text-center bg-white rounded-xl border border-gray-200">
      <AlertCircle className="h-10 w-10 mx-auto mb-3 text-red-700 opacity-60" />
      <p className="text-sm text-red-700">Your profile could not be loaded. Refresh the page to try again.</p>
    </div>;
  }

  const toggleInterest = (i: string) => {
    setForm((f: any) => ({
      ...f,
      travelInterests: f.travelInterests.includes(i)
        ? f.travelInterests.filter((x: string) => x !== i)
        : [...f.travelInterests, i],
    }));
  };

  const save = async () => {
    try {
      await update.mutateAsync({
        ...form,
        nationality: form.nationality.trim().toUpperCase(),
        preferredDateFrom: form.preferredDateFrom || null,
        preferredDateTo: form.preferredDateTo || null,
      } as any);
      toast.success('Profile saved');
      refetch();
    } catch (e: any) {
      toast.error(apiErrorMessage(e, 'Your profile could not be saved. Try again.'));
    }
  };

  const initials = (form.displayName || user?.displayName || 'U').split(' ').map((s: string) => s[0]).join('').slice(0, 2).toUpperCase();


  return (
    <div className="space-y-5 pb-10 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">My profile</h1>
        <p className="text-sm text-gray-600 mt-0.5">Update your photo, contact info, travel interests, and privacy.</p>
      </div>

      {/* Cover + avatar */}
      <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
        <div className="relative h-40 bg-gradient-to-r from-brand-100 via-saudi-100 to-brand-200">
          {form.coverUrl && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={form.coverUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
          )}
          <div className="absolute right-3 top-3">
            <PhotoField name="cover" value={form.coverUrl} onChange={(coverUrl) => setForm((f: any) => ({ ...f, coverUrl }))} />
          </div>
        </div>
        <div className="-mt-10 flex flex-wrap items-end gap-4 px-5 pb-5">
          <div className="relative flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border-4 border-white bg-brand-500 text-xl font-bold text-white shadow-lg">
            {form.avatarUrl ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={form.avatarUrl} alt="" className="h-full w-full object-cover" />
            ) : initials}
          </div>
          <PhotoField name="photo" value={form.avatarUrl} onChange={(avatarUrl) => setForm((f: any) => ({ ...f, avatarUrl }))} />
        </div>
      </div>

      {/* Basic info */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
        <h2 className="text-sm font-bold text-gray-900 inline-flex items-center gap-2">
          <UserIcon className="h-4 w-4" /> Basic info
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Display name">
            <Input aria-label="Display Name" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} className="input" />
          </Field>
          <Field label="Email (read only)">
            <Input aria-label="Email (read only)" value={user?.email ?? ''} readOnly className="input bg-gray-50 text-gray-600" />
          </Field>
          <Field label="Phone">
            <Input aria-label="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="input" placeholder="+966 5xx xxx xxx" />
          </Field>
          <Field label="Nationality (ISO-2)">
            <Input aria-label="Nationality" value={form.nationality} maxLength={2} onChange={(e) => setForm({ ...form, nationality: e.target.value.toUpperCase() })} className="input" placeholder="SA" />
          </Field>
          <Field label="City">
            <Input aria-label="City" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} className="input" />
          </Field>
        </div>
        <Field label="Headline">
          <Input aria-label="Headline" value={form.headline} maxLength={200} onChange={(e) => setForm({ ...form, headline: e.target.value })} className="input" placeholder="e.g. Umrah operator, Makkah" />
        </Field>
        <Field label="Bio">
          <Textarea aria-label="Bio" value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} rows={3} className="input resize-none" placeholder="A few words about yourself…" />
        </Field>
      </div>

      {/* Travel interests */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
        <h2 className="text-sm font-bold text-gray-900 inline-flex items-center gap-2">
          <Heart className="h-4 w-4" /> Travel interests
        </h2>
        <div className="flex flex-wrap gap-2">
          {INTEREST_OPTIONS.map((i) => {
            const active = form.travelInterests.includes(i);
            return (
              <Button variant="quiet" type="button"
                key={i}
                onClick={() => toggleInterest(i)}
                className={cn(
                  'text-xs px-3 py-1.5 rounded-full border font-medium transition-colors',
                  active ? 'bg-brand-500 text-white border-brand-500' : 'border-gray-200 text-gray-600 hover:border-brand-300',
                )}
              >
                {i.replace(/_/g, ' ')}
              </Button>
            );
          })}
        </div>
        <div className="pt-3 border-t border-gray-50 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Preferred travel from">
            <Input aria-label="Preferred Date From" type="date" value={form.preferredDateFrom} onChange={(e) => setForm({ ...form, preferredDateFrom: e.target.value })} className="input" />
          </Field>
          <Field label="Preferred travel to">
            <Input aria-label="Preferred Date To" type="date" value={form.preferredDateTo} onChange={(e) => setForm({ ...form, preferredDateTo: e.target.value })} className="input" />
          </Field>
        </div>
      </div>

      {/* Privacy */}
      <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
        <h2 className="text-sm font-bold text-gray-900 inline-flex items-center gap-2">
          <Shield className="h-4 w-4" /> Privacy
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Who can see my profile">
            <Select aria-label="Profile Visibility" value={form.profileVisibility} onChange={(e) => setForm({ ...form, profileVisibility: e.target.value })} className="input bg-white">
              <option value="PUBLIC">Everyone</option>
              <option value="CONNECTIONS">My connections</option>
              <option value="PRIVATE">Only me</option>
            </Select>
          </Field>
          <Field label="Who can see my contact info">
            <Select aria-label="Contact Visibility" value={form.contactVisibility} onChange={(e) => setForm({ ...form, contactVisibility: e.target.value })} className="input bg-white">
              <option value="PUBLIC">Everyone</option>
              <option value="CONNECTIONS">My connections</option>
              <option value="PRIVATE">Only me</option>
            </Select>
          </Field>
        </div>
      </div>

      <div className="flex justify-end">
        <Button variant="quiet" type="button"
          onClick={save}
          disabled={update.isPending}
          className="flex items-center gap-2 px-5 py-2.5 text-sm bg-brand-500 hover:bg-brand-600 text-white rounded-xl shadow-sm disabled:opacity-50"
        >
          {update.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save profile
        </Button>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-gray-600 mb-1">{label}</span>
      {children}
    </label>
  );
}
