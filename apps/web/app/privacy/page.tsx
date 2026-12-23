import type { ReactNode } from 'react';
import Link from 'next/link';
import { PublicShell } from '@/components/public/public-chrome';
import { COMPANY } from '@/lib/company';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Privacy Policy',
  description: 'What personal information Umrah Connect collects, why, who can see it and how to delete it.',
  path: '/privacy',
});

// Every statement here must stay true of the code (C13, Play User Data policy). What deletion
// removes and keeps mirrors platform/api/src/modules/auth/account-deletion.service.ts. Nothing
// purges kept records on a schedule, so no fixed period is promised. Not legal advice.
type Section = { h: string; p?: string[]; list?: string[]; after?: ReactNode };

const SECTIONS: Section[] = [
  {
    h: '1. Who runs Umrah Connect',
    p: [
      `Umrah Connect is a product of ${COMPANY.legalName}, ${COMPANY.address}, which operates the service. On Google Play the developer is listed as ${COMPANY.playDeveloper}.`,
      'Travel operators who use Umrah Connect decide what they record about their own travelers. For those records the operator is responsible for the data, and we process it on their behalf.',
    ],
  },
  {
    h: '2. Information we collect',
    list: [
      'Account details: your name, email address, phone number, password (stored only as a hash), the organization you belong to and your role. If you sign in with Google, we receive your name, email address and profile picture from Google.',
      'Traveler (pilgrim) records: operator staff enter these on the traveler’s behalf. They can include name (also in Arabic), gender, date of birth, nationality, email, phone, address, passport number and expiry, and notes. Notes and trip incident reports can mention health or other needs.',
      'Documents: PDF or image files uploaded for a trip or visa application, such as passport scans, photos, vaccination records, ID cards, birth and marriage certificates, proof of mahram and bank statements.',
      'Bookings, invoices and payments: what was booked, amounts, invoices, payment and refund records. Card details are entered on the payment processor’s form; we do not receive or store full card numbers.',
      'Provider and business details: for hotels, transport companies, visa agencies and operators, business and licence details submitted for verification, and for transport companies, driver names, phone numbers, licence numbers and ID or Iqama numbers.',
      'Messages and community content: direct messages, posts, comments, group discussions, your public profile (such as headline, bio, city and pictures), the reports you send us and the people you block. Before a picture for a profile, post, group or listing is stored, we remove hidden details such as the place and camera it was taken with.',
      'Security logs: the IP address and browser or device description used when you sign in and when actions are recorded in our audit log, used to protect accounts and investigate misuse.',
    ],
  },
  {
    h: '3. How we use your information',
    p: [
      'We use this information to run the service: to manage bookings, visas, rooms and transport, to take payments and issue refunds, to verify providers, to send account and trip emails, to provide support and to keep the service secure. Each organization’s records are kept separate from every other organization’s. We do not sell personal information and we do not use it for advertising.',
    ],
  },
  {
    h: '4. Who can see it',
    list: [
      'Your organization: staff of the operator that holds a traveler record see it according to their role.',
      'Providers in your trip: booking details needed to deliver a service are shared with the hotel, transport company or visa agency involved.',
      'Contact details after you accept an offer: when you accept a provider’s offer on a request you posted, that provider sees your name, phone number and email address, and you see the provider’s business phone and email. The screen says so before you accept. Other providers do not see them. This stops when the booking made from the offer is cancelled, when either account is deleted, or when one of you blocks the other.',
      'Travelers: a traveler who accepts an invitation from their operator sees their own booking, group and visa status and the invoices issued to them, with the amounts paid and still due. They never see passport, medical or internal details, drafts, or an invoice issued to another traveler.',
      'Our moderators: when someone reports a post, comment, message or profile, moderators see the report and what was reported, and can remove it. You can also block accounts. Posts, comments and profile texts are checked automatically against a list of offensive words.',
      'Community content: posts are visible to the audience chosen when posting (everyone, verified accounts, or a chosen group of roles or followers). Direct messages are visible to the people in the conversation. If one of them reports a message, our moderators see it.',
    ],
  },
  {
    h: '5. Service providers we use',
    list: [
      'Website hosting: Vercel.',
      'Application server and database: Hostinger.',
      'File storage for uploaded documents and images: Cloudflare R2. Uploaded documents are private; each one opens through a link that expires after a few minutes. Some older traveler records may hold a web link to an outside site instead of an upload, until staff replace it; we do not control that site.',
      'Card payments on the website: Stripe.',
      'Sign in with Google: Google.',
      'Email delivery: Hostinger.',
    ],
  },
  {
    h: '6. Security',
    p: [
      'Data travels over encrypted connections (HTTPS). Access is limited by role and organization, and important actions are recorded in an audit log. An uploaded document opens only for someone allowed to see it, through a link that expires after a few minutes.',
    ],
  },
  {
    h: '7. Deleting your account',
    p: [
      'You can delete your account yourself: sign in, open Settings, choose “Delete account”, and confirm with your password, or with a recent Google sign-in if your account has no password. Deleting signs you out on every device. If you are the only administrator of an organization with other members, make another member an administrator first. If you are its only member, close its open bookings and payments first; its listings are then taken down with your account.',
    ],
    after: (
      <p className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">
        The steps are also on the <Link href="/account/delete" className="font-medium text-brand-600 underline">account deletion page</Link>, which you can open without signing in.
        That page also lists what is removed and what is kept.
        Traveler records that an operator holds about you belong to that operator; ask them to correct them or to delete them permanently.
      </p>
    ),
  },
  {
    h: '8. Retention',
    p: [
      'We keep account information while your account exists. After you delete it, booking, invoice and payment records are kept for as long as accounting and legal obligations or an open dispute require, and security logs for as long as they are needed to protect accounts and investigate misuse.',
      `There is no fixed date on which these kept records are deleted automatically. You can ask us to review or delete what we still hold about you by emailing ${COMPANY.email}.`,
    ],
  },
  {
    h: '9. Your rights',
    p: [
      'You can see and correct your account details in Settings, delete your account as described above, and ask us for a copy of your information or to correct or delete it.',
    ],
  },
  {
    h: '10. Contact',
    p: [`For privacy questions or requests, email ${COMPANY.email}.`],
  },
];

export default function PrivacyPage() {
  return (
    <PublicShell>
      <section className="max-w-3xl mx-auto px-6 lg:px-8 pt-16 pb-16">
        <p className="text-[11px] font-bold tracking-[0.14em] text-gold-800">LEGAL</p>
        <h1 className="font-heading text-4xl font-extrabold text-brand-600 mt-2">Privacy Policy</h1>
        <p className="text-[13px] text-gray-600 mt-2">Last updated: December 2026</p>
        <p className="text-[15px] text-gray-600 mt-6 leading-relaxed">
          This Privacy Policy explains what Umrah Connect collects, why, who can see it, and how to delete your account —
          on the website and the mobile app, for travelers, operators, hotels, transport companies, visa agencies and finance teams.
        </p>
        <div className="mt-8 space-y-6">
          {SECTIONS.map((s) => (
            <div key={s.h}>
              <h2 className="font-heading font-bold text-lg text-gray-900">{s.h}</h2>
              {s.p?.map((text) => (
                <p key={text} className="text-[14.5px] text-gray-600 mt-2 leading-relaxed">{text}</p>
              ))}
              {s.list && (
                <ul className="mt-2 list-disc space-y-1.5 ps-5 text-[14.5px] text-gray-600 leading-relaxed">
                  {s.list.map((text) => <li key={text}>{text}</li>)}
                </ul>
              )}
              {s.after}
            </div>
          ))}
        </div>
      </section>
    </PublicShell>
  );
}
