import { FileCheck2, FileSpreadsheet, CreditCard, KeyRound, Printer, Database, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { PublicShell, PublicHero, CTASection } from '@/components/public/public-chrome';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Integrations',
  description: 'What Umrah Connect works with today, including card payments, Google sign-in and spreadsheets, and what is not available yet.',
  path: '/integrations',
});

const INTEGRATIONS = [
  { Icon: CreditCard, t: 'Card payments', d: 'Card payments run through Stripe, where they are switched on for an invoice or booking. Cash and bank transfers can be recorded by hand.', status: 'Available' },
  { Icon: KeyRound, t: 'Google sign-in', d: 'Sign in with a Google account where it is offered on the login page, or with an email address and password.', status: 'Available' },
  { Icon: FileSpreadsheet, t: 'Spreadsheets', d: 'Download bookings, pilgrims, payments and reports as CSV files that open in Excel, with Arabic names intact.', status: 'Available' },
  { Icon: Printer, t: 'Invoices as PDF', d: 'Print an invoice or save it as a PDF from your browser to send to your customer.', status: 'Available' },
  { Icon: FileCheck2, t: 'Nusuk and Masar', d: 'Umrah Connect organizes visa applications and documents. It is not connected to the official portals, so you still submit there yourself.', status: 'Not connected' },
  { Icon: Database, t: 'Partner API', d: 'There is no public API yet. If you need one, tell us what you want to connect.', status: 'Not available' },
];

export default function IntegrationsPage() {
  return (
    <PublicShell>
      <PublicHero eyebrow="INTEGRATIONS" title="What Umrah Connect works with." subtitle="What you can use today, and what is not connected yet." />
      <section className="max-w-6xl mx-auto px-6 lg:px-8 pb-16">
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {INTEGRATIONS.map(({ Icon, t, d, status }) => (
            <div key={t} className="bg-white rounded-2xl border border-sandstone/60 p-6">
              <div className="flex items-center justify-between mb-3">
                <div className="w-11 h-11 rounded-xl bg-brand-50 flex items-center justify-center"><Icon className="h-5 w-5 text-brand-600" /></div>
                <span className={`text-[10.5px] font-bold px-2 py-1 rounded-full ${status === 'Available' ? 'bg-brand-50 text-brand-700' : 'bg-gold-50 text-gold-800'}`}>{status}</span>
              </div>
              <p className="font-heading font-bold text-gray-900">{t}</p>
              <p className="text-[13px] text-gray-600 mt-1.5 leading-relaxed">{d}</p>
            </div>
          ))}
        </div>
        <div className="mt-8 text-center">
          <Link href="/partners" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600 hover:gap-2.5 transition-all">
            Tell us what you need to connect <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </section>
      <CTASection />
    </PublicShell>
  );
}
