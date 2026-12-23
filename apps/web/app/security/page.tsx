import { ShieldCheck, Lock, KeyRound, ScrollText, Users, Database } from 'lucide-react';
import { PublicShell, PublicHero, CTASection } from '@/components/public/public-chrome';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Security',
  description: 'How Umrah Connect protects accounts, documents and each organization’s records.',
  path: '/security',
});

const ITEMS = [
  { Icon: Lock, t: 'Account authentication', d: 'Sessions are short and renewed with single-use tokens. Passwords are stored only as bcrypt hashes, never as text.' },
  { Icon: Users, t: 'Role-based access control', d: 'What each person can see and do depends on their role, and the server checks it on every request.' },
  { Icon: Database, t: 'Separate organizations', d: 'Each organization’s records are kept apart from every other organization’s, down to the database.' },
  { Icon: ScrollText, t: 'Audit logging', d: 'Important changes are recorded with who made them and when.' },
  { Icon: KeyRound, t: 'KYC verification', d: 'Provider organizations submit business documents, and we review them before they can trade. Verified sellers carry a badge.' },
  { Icon: ShieldCheck, t: 'Application controls', d: 'Input is checked on the server, uploads are limited by type and size, and private documents open only for people allowed to see them.' },
];

export default function SecurityPage() {
  return (
    <PublicShell>
      <PublicHero eyebrow="SECURITY & TRUST" title="Built for trust and protection." subtitle="Umrah Connect holds passport details, bookings and payments. This is how we protect them." />
      <section className="max-w-6xl mx-auto px-6 lg:px-8 pb-16">
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {ITEMS.map(({ Icon, t, d }) => (
            <div key={t} className="bg-white rounded-2xl border border-sandstone/60 p-6">
              <div className="w-11 h-11 rounded-xl bg-brand-50 flex items-center justify-center mb-3"><Icon className="h-5 w-5 text-brand-600" /></div>
              <p className="font-heading font-bold text-gray-900">{t}</p>
              <p className="text-[13px] text-gray-600 mt-1.5 leading-relaxed">{d}</p>
            </div>
          ))}
        </div>
      </section>
      <CTASection title="Questions about security or compliance?" subtitle="Contact us and we will answer them." />
    </PublicShell>
  );
}
