'use client';
import { PASSWORD_HINT, passwordProblem } from '@/lib/password-policy';
import { apiErrorMessage } from '@/lib/api-error';
import { Input, Button, Checkbox } from '@/components/ui/system';
import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  UserRound, Building2, Hotel, Bus, FileCheck2, Wallet,
  ArrowRight, ArrowLeft, Loader2, CheckCircle2,
} from 'lucide-react';
import { toast } from 'sonner';
import { PublicHeader, PublicFooter } from '@/components/public/public-chrome';
import { apiClient } from '@/lib/api';
import { acceptSession } from '@/lib/session';
import { googleStartUrl } from '@/lib/google-sign-in';
import { useGoogleSignInStatus } from '@/hooks/use-auth';
import { useAuthContext } from '@/components/providers/auth-provider';
import { apiErrorCode } from '@/lib/account-deletion';
import { landingPathFor } from '@/lib/workspace-access';
import { safeReturnPath } from '@/lib/safe-return-path';
import { GoogleButton, OrDivider, StubGoogleNotice } from '@/components/settings/google-button';
import { organizationTypeFor, registerOrganizationPath, rememberSignupInterest } from '@/lib/signup-interest';

// Role interest is sent to registration; it does not assign permissions or activate a workspace.
const ROLES = [
  { id: 'pilgrim', label: 'Traveler / Pilgrim', desc: 'Plan and book your Umrah journey', Icon: UserRound },
  { id: 'operator', label: 'Umrah Operator / Agency', desc: 'Full CRM & operations', Icon: Building2 },
  { id: 'hotel', label: 'Hotel / Accommodation', desc: 'Manage rooms and bookings', Icon: Hotel },
  { id: 'transport', label: 'Transport Company', desc: 'Fleet, drivers and routes', Icon: Bus },
  { id: 'compliance', label: 'Visa Agency', desc: 'Visa processing & compliance', Icon: FileCheck2 },
  { id: 'finance', label: 'Finance Manager', desc: 'Invoices and reconciliation', Icon: Wallet },
];

export default function SignupPage() {
  const router = useRouter();
  const { setUser } = useAuthContext();
  const google = useGoogleSignInStatus();
  const [step, setStep] = useState<1 | 2>(1);
  // Where the person was going, such as an invitation. Read after mount: this page is statically rendered.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => setReturnTo(safeReturnPath(new URLSearchParams(window.location.search).get('returnTo'))), []);
  const loginHref = returnTo ? `/login?returnTo=${encodeURIComponent(returnTo)}` : '/login';
  const [role, setRole] = useState('');
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', password: '' });
  // Registration requires agreeing to the Terms and Privacy Policy (API: acceptTerms, 400 TERMS_REQUIRED).
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [termsRefused, setTermsRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // The step's button or back link is gone once the step changes: focus would fall to the page itself.
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    stepHeading.current?.focus();
  }, [step]);

  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const touch = (k: string) => setTouched((t) => ({ ...t, [k]: true }));
  // Inline field errors, shown on blur; input is always preserved.
  const fieldErrors: Record<string, string> = {
    firstName: form.firstName.trim() ? '' : 'First name is required.',
    email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email) ? '' : 'Enter a valid email address.',
    password: passwordProblem(form.password),
    terms: acceptTerms && !termsRefused ? '' : 'Agree to the Terms and Privacy Policy to create an account.',
  };
  const fieldErr = (k: string) => (touched[k] ? fieldErrors[k] : '');
  const roleMeta = ROLES.find((r) => r.id === role);
  const organizationType = organizationTypeFor(role);
  // An invitation goes first; otherwise a company continues with registering its organization.
  const destination = returnTo ?? (organizationType ? registerOrganizationPath(organizationType) : null);
  const nextStep = organizationType
    ? 'Next, you confirm your email address and register your organization. Its workspace opens once we have checked its documents.'
    : role === 'finance'
      ? 'Your organization gives you finance access: after signing up, ask its administrator to invite this email address from their Team page.'
      : '';

  /** Google sign-up needs the same agreement: without it, take the person to the box. */
  const askForTerms = () => {
    touch('terms');
    document.getElementById('signup-terms')?.focus();
  };

  const submit = async () => {
    setErr('');
    setTouched({ firstName: true, email: true, password: true, terms: true });
    // Nothing else changes on screen near the button: a keyboard or screen-reader user has to be taken to the problem.
    const invalid = (['firstName', 'email', 'password', 'terms'] as const).find((field) => fieldErrors[field]);
    if (invalid) {
      document.getElementById(`signup-${invalid}`)?.focus();
      return;
    }
    setBusy(true);
    let accessToken: string | undefined;
    try {
      const { data } = await apiClient.post('/auth/register', {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim() || form.firstName.trim(),
        email: form.email.trim(),
        password: form.password,
        roleInterest: role,
        acceptTerms: true,
      });
      accessToken = data?.data?.accessToken;
    } catch (e: any) {
      if (apiErrorCode(e) === 'TERMS_REQUIRED') {
        setTermsRefused(true);
        setBusy(false);
        document.getElementById('signup-terms')?.focus();
        return;
      }
      setErr(apiErrorMessage(e, 'Could not create your account. This email may already be registered.'));
      setBusy(false);
      return;
    }
    // Registration already opened a session (httpOnly refresh cookie + access
    // token): use it instead of asking the person to sign in again. The
    // workspace then shows the "confirm your email" banner.
    try {
      const user = await acceptSession(accessToken ?? '');
      setUser(user);
      if (organizationType) rememberSignupInterest(user.id, organizationType);
      toast.success('Account created. We sent you an email to confirm your address.');
      router.push(destination ?? landingPathFor(user));
    } catch {
      toast.success('Account created. Sign in to continue.');
      router.push(loginHref);
    }
  };

  return (
    <div className="min-h-screen bg-ivory text-gray-900 flex flex-col">
      <PublicHeader />
      <main id="public-main" tabIndex={-1} className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-2xl">
          {/* progress */}
          <div className="flex items-center justify-center gap-2 mb-8">
            <span className={`flex items-center gap-1.5 text-[12px] font-semibold ${step === 1 ? 'text-brand-600' : 'text-brand-400'}`}>
              <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${step === 1 ? 'bg-brand-500 text-white' : 'bg-brand-100 text-brand-600'}`}>1</span> Choose role
            </span>
            <span className="w-8 h-px bg-sandstone" />
            <span className={`flex items-center gap-1.5 text-[12px] font-semibold ${step === 2 ? 'text-brand-600' : 'text-gray-600'}`}>
              <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] ${step === 2 ? 'bg-brand-500 text-white' : 'bg-gray-100 text-gray-600'}`}>2</span> Your details
            </span>
          </div>

          {step === 1 ? (
            <div>
              <div className="text-center mb-7">
                <h1 ref={stepHeading} tabIndex={-1} className="font-heading text-3xl font-extrabold text-brand-600 outline-none">Get started with Umrah Connect</h1>
                <p className="text-[15px] text-gray-600 mt-2">Choose what describes you best. Companies register their organization right after creating the account.</p>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                {ROLES.map(({ id, label, desc, Icon }) => (
                  <Button variant="quiet" type="button"
                    key={id} onClick={() => { setRole(id); setStep(2); }}
                    className="text-left bg-white rounded-2xl border border-sandstone/60 p-4 flex items-center gap-3.5 hover:border-brand-400 hover:shadow-lg hover:shadow-brand-900/5 transition-all group"
                  >
                    <div className="w-11 h-11 rounded-xl bg-brand-50 flex items-center justify-center shrink-0 group-hover:bg-brand-500 transition-colors">
                      <Icon className="h-5 w-5 text-brand-600 group-hover:text-white transition-colors" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-heading font-bold text-gray-900 text-[14px]">{label}</p>
                      <p className="text-[12px] text-gray-600">{desc}</p>
                    </div>
                    <ArrowRight className="h-4 w-4 text-gray-300 group-hover:text-brand-500 transition-colors" />
                  </Button>
                ))}
              </div>
              <p className="text-center text-[13px] text-gray-600 mt-6">
                Already have an account? <Link href={loginHref} className="font-semibold text-brand-600 hover:underline">Log in</Link>
              </p>
            </div>
          ) : (
            <div className="max-w-md mx-auto">
              <Button variant="quiet" type="button" onClick={() => setStep(1)} className="inline-flex items-center gap-1.5 text-[13px] text-gray-600 hover:text-brand-600 mb-4">
                <ArrowLeft className="h-4 w-4" /> Back to roles
              </Button>
              <div className="bg-white rounded-2xl border border-sandstone/60 p-6 sm:p-8">
                <div className="flex items-center gap-3 mb-5">
                  {roleMeta && <div className="w-10 h-10 rounded-xl bg-brand-50 flex items-center justify-center"><roleMeta.Icon className="h-5 w-5 text-brand-600" /></div>}
                  <div>
                    <h1 ref={stepHeading} tabIndex={-1} className="font-heading font-bold text-gray-900 outline-none">Create your account</h1>
                    <p className="text-[12px] text-gray-600">Signing up as <span className="text-brand-600 font-semibold">{roleMeta?.label}</span></p>
                  </div>
                </div>
                {nextStep && (
                  <div className="flex items-start gap-2 bg-gold-50 border border-gold-200 rounded-xl p-3 mb-4">
                    <CheckCircle2 className="h-4 w-4 text-gold-800 shrink-0 mt-0.5" />
                    <p className="text-[12px] text-gold-800">{nextStep}</p>
                  </div>
                )}
                {google.data?.enabled && (
                  <div className="mb-1">
                    {/* Google always creates a Traveler account, like the form below. */}
                    <GoogleButton href={acceptTerms ? googleStartUrl(destination, { acceptTerms: true }) : undefined} onClick={askForTerms} label="Sign up with Google" />
                    <p className="mt-2 text-[11px] text-gray-600 text-center">To sign up with Google, first agree to the Terms and Privacy Policy below.</p>
                    {google.data.mode === 'local-stub' && <StubGoogleNotice />}
                    <OrDivider />
                  </div>
                )}
                <form noValidate onSubmit={event => { event.preventDefault(); void submit(); }} method="post" className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="signup-firstName" className="mb-2 block text-sm font-medium">First name</label><Input id="signup-firstName" name="firstName" autoComplete="given-name" aria-describedby="signup-firstName-error" value={form.firstName} onChange={(e) => set('firstName', e.target.value)} onBlur={() => touch('firstName')} aria-invalid={!!fieldErr('firstName')} placeholder="First name" className={`w-full text-sm px-3.5 py-2.5 border rounded-xl outline-none focus:border-brand-400 ${fieldErr('firstName') ? 'border-red-700' : 'border-gray-500'}`} />
                      {fieldErr('firstName') && <p id="signup-firstName-error" className="text-sm text-red-700 mt-1">{fieldErr('firstName')}</p>}
                    </div>
                    <div><label htmlFor="signup-lastName" className="mb-2 block text-sm font-medium">Last name</label><Input id="signup-lastName" name="lastName" autoComplete="family-name" aria-describedby="signup-lastName-error" value={form.lastName} onChange={(e) => set('lastName', e.target.value)} placeholder="Last name" className="text-sm px-3.5 py-2.5 rounded-xl outline-none focus:border-brand-400" /></div>
                  </div>
                  <div>
                    <label htmlFor="signup-email" className="mb-2 block text-sm font-medium">Email address</label><Input id="signup-email" name="email" autoComplete="email" aria-describedby="signup-email-error" value={form.email} onChange={(e) => set('email', e.target.value)} onBlur={() => touch('email')} type="email" aria-invalid={!!fieldErr('email')} placeholder="Email address" className={`w-full text-sm px-3.5 py-2.5 border rounded-xl outline-none focus:border-brand-400 ${fieldErr('email') ? 'border-red-700' : 'border-gray-500'}`} />
                    {fieldErr('email') && <p id="signup-email-error" className="text-sm text-red-700 mt-1">{fieldErr('email')}</p>}
                  </div>
                  <div>
                    <label htmlFor="signup-password" className="mb-2 block text-sm font-medium">Password</label><Input id="signup-password" name="password" autoComplete="new-password" aria-describedby="signup-password-hint signup-password-error" value={form.password} onChange={(e) => set('password', e.target.value)} onBlur={() => touch('password')} type="password" aria-invalid={!!fieldErr('password')} placeholder="Password" title={PASSWORD_HINT} className={`w-full text-sm px-3.5 py-2.5 border rounded-xl outline-none focus:border-brand-400 ${fieldErr('password') ? 'border-red-700' : 'border-gray-500'}`} />
                    <p id="signup-password-hint" className="text-xs text-gray-600 mt-1">{PASSWORD_HINT}</p>
                    {fieldErr('password') && <p id="signup-password-error" className="text-sm text-red-700 mt-1">{fieldErr('password')}</p>}
                  </div>
                  <div>
                    <div className="flex items-start gap-2.5">
                      <Checkbox id="signup-terms" name="acceptTerms" checked={acceptTerms} onChange={(e) => { setAcceptTerms(e.target.checked); setTermsRefused(false); touch('terms'); }} aria-invalid={!!fieldErr('terms')} aria-describedby={fieldErr('terms') ? 'signup-terms-error' : undefined} className="mt-0.5 shrink-0" />
                      <label htmlFor="signup-terms" className="text-sm text-gray-700">I agree to the <Link href="/terms" target="_blank" rel="noopener" className="text-brand-600 underline">Terms<span className="sr-only"> (opens in a new tab)</span></Link> and the <Link href="/privacy" target="_blank" rel="noopener" className="text-brand-600 underline">Privacy Policy<span className="sr-only"> (opens in a new tab)</span></Link>.</label>
                    </div>
                    {fieldErr('terms') && <p id="signup-terms-error" className="text-sm text-red-700 mt-1">{fieldErr('terms')}</p>}
                  </div>
                  {err && <p role="alert" className="text-[13px] text-red-600">{err}</p>}
                  <Button type="submit" disabled={busy} className="w-full">
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />} Create account
                  </Button>
                </form>
              </div>
            </div>
          )}
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}
