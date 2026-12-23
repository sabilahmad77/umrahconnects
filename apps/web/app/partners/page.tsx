import { Handshake, Hotel, Bus, FileCheck2, Code2, Building2 } from 'lucide-react';
import { PublicShell, PublicHero } from '@/components/public/public-chrome';
import { InquiryForm } from '@/components/public/inquiry-form';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Partners',
  description: 'Offer your hotel, transport, visa or travel services on Umrah Connect.',
  path: '/partners',
});

const TYPES = [
  { Icon: Hotel, t: 'Hotels & accommodation', d: 'List rooms and reach operators and pilgrims directly.' },
  { Icon: Bus, t: 'Transport providers', d: 'Offer fleet and transfer services across the journey.' },
  { Icon: FileCheck2, t: 'Visa agencies', d: 'Offer visa services and manage applications.' },
  { Icon: Building2, t: 'Operators & agencies', d: 'Run your trips and sell packages on the marketplace.' },
  { Icon: Code2, t: 'Technology partners', d: 'Tell us what you would like to connect. There is no public API yet.' },
  { Icon: Handshake, t: 'Strategic partners', d: 'Talk to us about other ways to work together.' },
];

export default function PartnersPage() {
  return (
    <PublicShell>
      <PublicHero eyebrow="PARTNERS" title="Grow with Umrah Connect." subtitle="Offer your services to operators and travelers on Umrah Connect, or talk to us about working together." />
      <section className="max-w-6xl mx-auto px-6 lg:px-8 pb-12">
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {TYPES.map(({ Icon, t, d }) => (
            <div key={t} className="bg-white rounded-2xl border border-sandstone/60 p-5">
              <div className="w-11 h-11 rounded-xl bg-brand-50 flex items-center justify-center mb-3"><Icon className="h-5 w-5 text-brand-600" /></div>
              <p className="font-heading font-bold text-gray-900">{t}</p>
              <p className="text-[13px] text-gray-600 mt-1.5 leading-relaxed">{d}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="max-w-2xl mx-auto px-6 lg:px-8 pb-16">
        <div className="text-center mb-6">
          <h2 className="font-heading font-bold text-2xl text-gray-900">Become a partner</h2>
          <p className="text-[14px] text-gray-600 mt-2">Tell us about your business and how you&apos;d like to partner. We will reply by email.</p>
        </div>
        <InquiryForm
          type="PARTNER"
          fields={['name', 'company', 'email', 'phone', 'message']}
          cta="Submit partner inquiry"
          metadata={{ source: 'partners' }}
          successText="Thank you. We have received your message and will reply by email."
        />
      </section>
    </PublicShell>
  );
}
