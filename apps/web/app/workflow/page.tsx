import { Search, GitCompare, FileSignature, CheckCircle2, CreditCard, Bell, Map, Users2 } from 'lucide-react';
import { PublicShell, PublicHero, CTASection } from '@/components/public/public-chrome';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'How it works',
  description: 'How a trip moves through Umrah Connect, from finding a service to booking, paying and traveling.',
  path: '/workflow',
});

const STEPS = [
  { Icon: Search, t: 'Search', d: 'Browse hotel, transport, visa and package listings, and check who offers each one.' },
  { Icon: GitCompare, t: 'Compare', d: 'Look at price, location, what is included and any ratings. Ask the provider about availability.' },
  { Icon: FileSignature, t: 'Request / Book', d: 'Send a request or book a listing. Providers reply with an answer or an offer.' },
  { Icon: CheckCircle2, t: 'Confirmation', d: 'Check the service, dates, number of people and price. The provider confirms the booking, and you get a notice.' },
  { Icon: CreditCard, t: 'Payment / Invoice', d: 'Pay with the options shown on your marketplace booking, where you see what is paid and what is still due. An operator you book with directly sends you its own invoice.' },
  { Icon: Bell, t: 'Notifications', d: 'You get a notice when a booking, payment, visa or request changes.' },
  { Icon: Map, t: 'Travel Management', d: 'See your bookings and requests. When your operator links your record to your account, their trip plan and your visa status appear too.' },
  { Icon: Users2, t: 'Provider Coordination', d: 'Behind the scenes, each provider manages their own rooms, vehicles, applications and invoices.' },
];

export default function WorkflowPage() {
  return (
    <PublicShell>
      <PublicHero
        eyebrow="HOW UMRAH CONNECT WORKS"
        title="From first search to the journey itself."
        subtitle="The steps depend on the service: some you book at once, others start with a question or a request."
      />
      <section className="max-w-6xl mx-auto px-6 lg:px-8 pb-16">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {STEPS.map(({ Icon, t, d }, i) => (
            <div key={t} className="bg-white rounded-2xl border border-sandstone/60 p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="w-11 h-11 rounded-xl bg-brand-50 flex items-center justify-center">
                  <Icon className="h-5 w-5 text-brand-600" />
                </div>
                <span className="text-[11px] font-bold text-gold-800">STEP {i + 1}</span>
              </div>
              <p className="font-heading font-bold text-gray-900">{t}</p>
              <p className="text-[13px] text-gray-600 mt-1.5 leading-relaxed">{d}</p>
            </div>
          ))}
        </div>
      </section>
      <CTASection title="See the full workflow inside the platform" subtitle="Create an account, or look through the marketplace first." />
    </PublicShell>
  );
}
