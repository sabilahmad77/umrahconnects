import Link from 'next/link';
import { PublicShell } from '@/components/public/public-chrome';
import { COMPANY } from '@/lib/company';

export const metadata = { title: 'Delete your account — Umrah Connect' };

/**
 * Public account deletion page (C14). Google Play asks for a web link that explains how to
 * delete an account, reachable without signing in; this is the URL for the Data safety form.
 */
export default function AccountDeletionPage() {
  return (
    <PublicShell>
      <section className="max-w-3xl mx-auto px-6 lg:px-8 pt-16 pb-16">
        <p className="text-[11px] font-bold tracking-[0.14em] text-gold-800">ACCOUNT</p>
        <h1 className="font-heading text-4xl font-extrabold text-brand-600 mt-2">Delete your Umrah Connect account</h1>
        <p className="text-[15px] text-gray-600 mt-6 leading-relaxed">
          Umrah Connect, published on Google Play by VentraM Tech, lets you delete your account yourself, on the website or
          in the mobile app.
        </p>

        <h2 className="font-heading font-bold text-lg text-gray-900 mt-8">How to delete your account</h2>
        <ol className="mt-2 list-decimal space-y-1.5 ps-5 text-[14.5px] text-gray-600 leading-relaxed">
          <li><Link href="/login" className="font-medium text-brand-600 underline">Sign in</Link> with the account you want to delete.</li>
          <li>Open <Link href="/settings" className="font-medium text-brand-600 underline">Settings</Link> and go to “Delete account”.</li>
          <li>Choose “Delete account” and confirm. If your account has a password, you enter it to confirm.</li>
        </ol>
        <p className="text-[14.5px] text-gray-600 mt-3 leading-relaxed">
          Your account is deleted and you are signed out on every device. This cannot be undone.
          If your account signs in only with Google and your last sign-in was more than 10 minutes ago, you are asked to sign
          in with Google again first.
        </p>

        <h2 className="font-heading font-bold text-lg text-gray-900 mt-8">If you manage an organization</h2>
        <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
          An organization with other members cannot be left without an administrator. If you are its only administrator, make
          another member an administrator on the Team page first, or <Link href="/contact" className="font-medium text-brand-600 underline">contact us</Link> if
          you cannot, then delete your account.
        </p>
        <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
          If you are its only member, complete, cancel or refund its open bookings, invoices and payments first. When your
          account is then deleted, the organization’s listings are taken down.
        </p>

        <h2 className="font-heading font-bold text-lg text-gray-900 mt-8">What is deleted and what is kept</h2>
        <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
          Deleted: your name, email address, phone number, password, linked Google account, profile details, preferences
          and the files you uploaded.
        </p>
        <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
          Kept: booking, invoice, payment and refund records, for as long as the tax, accounting and other laws that apply to
          us or to the travel operator require, and security logs needed to protect accounts. Your name and contact details
          are removed from marketplace bookings and inquiries. Posts, comments and messages you sent stay visible under the
          name “Deleted user”; delete them first if you do not want them kept.
        </p>
        <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
          A travel operator may hold a traveler record about you, for example passport details entered for your trip. That
          record belongs to the operator: ask them to correct or delete it.
        </p>

        <h2 className="font-heading font-bold text-lg text-gray-900 mt-8">Can’t sign in?</h2>
        <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
          <Link href="/forgot-password" className="font-medium text-brand-600 underline">Reset your password</Link>, then
          follow the steps above. For any other deletion request, email{' '}
          <a href={`mailto:${COMPANY.email}`} className="font-medium text-brand-600 underline">{COMPANY.email}</a>. See also our{' '}
          <Link href="/privacy" className="font-medium text-brand-600 underline">Privacy Policy</Link>.
        </p>
      </section>
    </PublicShell>
  );
}
