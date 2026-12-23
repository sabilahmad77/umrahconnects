import { Compass, HeartHandshake, ShieldCheck, Globe2 } from 'lucide-react';
import { PublicShell, PublicHero, CTASection } from '@/components/public/public-chrome';
import { COMPANY } from '@/lib/company';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'About us',
  description: 'Umrah Connect is one platform for everyone who plans, runs or takes an Umrah trip. It is a product of VentraM Software Development FZCO.',
  path: '/about',
});

const VALUES = [
  { Icon: HeartHandshake, t: 'Service first', d: 'Made to keep the trip calm for the pilgrim and the work light for the operator.' },
  { Icon: ShieldCheck, t: 'Trust & compliance', d: 'Provider verification, separate records for each organization and a log of important changes.' },
  { Icon: Globe2, t: 'One connected ecosystem', d: 'Travelers, operators, hotels, transport, visa and finance working through the same marketplace and bookings.' },
  { Icon: Compass, t: 'Purpose-built', d: 'Designed for Umrah: pilgrims, groups, visas, rooms and transfers are built in.' },
];

export default function AboutPage() {
  return (
    <PublicShell>
      <PublicHero
        eyebrow="ABOUT UMRAH CONNECT"
        title="The connected operating system for Umrah."
        subtitle="One place for the work that is otherwise spread over spreadsheets, group chats and paper."
      />
      <section className="max-w-5xl mx-auto px-6 lg:px-8 pb-12">
        <div className="bg-white rounded-2xl border border-sandstone/60 p-8">
          <p className="font-heading font-bold text-xl text-brand-600 mb-3">Our mission</p>
          <p className="text-[15px] text-gray-600 leading-relaxed">
            An Umrah trip depends on an operator, a hotel, a transport company and a visa agency working from the same
            facts. Umrah Connect gives each of them a workspace, and joins them through a shared marketplace, requests,
            bookings and invoices, so that travelers know what is booked and providers know what is owed.
          </p>
        </div>
      </section>
      <section aria-labelledby="about-company" className="max-w-5xl mx-auto px-6 lg:px-8 pb-12">
        <div className="bg-white rounded-2xl border border-sandstone/60 p-8">
          <h2 id="about-company" className="font-heading font-bold text-xl text-brand-600 mb-3">The company behind Umrah Connect</h2>
          <p className="text-[15px] text-gray-600 leading-relaxed">
            Umrah Connect is a product of {COMPANY.legalName}, part of{' '}
            <a href={COMPANY.website} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-600 underline">{COMPANY.group}</a>,
            the venture studio that also builds{' '}
            <a href="https://fann.art" target="_blank" rel="noopener noreferrer" className="font-medium text-brand-600 underline">FANN</a>, a platform for physical art.
          </p>
          <p className="text-[13px] text-gray-600 mt-3 leading-relaxed">{COMPANY.address}</p>
        </div>
      </section>
      <section className="max-w-6xl mx-auto px-6 lg:px-8 pb-16">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {VALUES.map(({ Icon, t, d }) => (
            <div key={t} className="bg-white rounded-2xl border border-sandstone/60 p-5">
              <div className="w-11 h-11 rounded-xl bg-brand-50 flex items-center justify-center mb-3">
                <Icon className="h-5 w-5 text-brand-600" />
              </div>
              <p className="font-heading font-bold text-gray-900">{t}</p>
              <p className="text-[13px] text-gray-600 mt-1.5 leading-relaxed">{d}</p>
            </div>
          ))}
        </div>
      </section>
      <CTASection />
    </PublicShell>
  );
}
