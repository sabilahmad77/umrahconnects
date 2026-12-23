import Link from 'next/link';
import { ArrowRight, Building2, Hotel, Bus, FileCheck2, Wallet, UserRound, CheckCircle2 } from 'lucide-react';
import { PublicShell, PublicHero, CTASection } from '@/components/public/public-chrome';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Solutions',
  description: 'What Umrah Connect does for travelers, operators, hotels, transport companies, visa agencies and finance teams.',
  path: '/solutions',
});

const SOLUTIONS = [
  {
    id: 'travelers', Icon: UserRound, role: 'Travelers / Pilgrims',
    headline: 'Plan, book and manage your sacred journey with confidence.',
    points: ['Browse hotels, transport, visa services and packages, and see which sellers are verified', 'Follow your bookings, and the trip plan and visa status your operator shares with you', 'Join groups and discussions in the Social Hub', 'Get a notice when a booking is confirmed, a payment is recorded or a provider replies'],
  },
  {
    id: 'operators', Icon: Building2, role: 'Operators / Agencies',
    headline: 'Run your entire Umrah operation from one connected workspace.',
    points: ['Pilgrim records with passport details, documents and groups', 'Requests, offers and bookings, from first question to confirmation', 'Hotel allotments, transport assignments and visa applications in one workspace', 'Invoices, payments, refunds and what each customer still owes'],
  },
  {
    id: 'hotels', Icon: Hotel, role: 'Hotels / Accommodation',
    headline: 'Keep rooms, guests and bookings in order.',
    points: ['Rooms, room types and allotments, with availability for the dates you check', 'Occupancy and booking figures on your dashboard', 'Guest bookings from request to check-out', 'List your property on the Umrah Connect marketplace'],
  },
  {
    id: 'transport', Icon: Bus, role: 'Transport / Logistics',
    headline: 'Vehicles, drivers and routes, planned in one place.',
    points: ['Manage vehicles, drivers and routes per group and departure', 'Assign a vehicle and driver to each trip', 'Plan airport, Makkah and Madinah transfers as reusable routes', 'See upcoming trips, seats sold and vehicles in service'],
  },
  {
    id: 'visa', Icon: FileCheck2, role: 'Visa Services',
    headline: 'A clear workspace for visa applications and documents.',
    points: ['Applications with a document checklist. You submit them on the official portals', 'Track submission, review, approval and rejection statuses', 'Manage applicant documents and service requests', 'See approval rates and applications by stage'],
  },
  {
    id: 'finance', Icon: Wallet, role: 'Finance / Payments',
    headline: 'Invoices, payments and balances that agree.',
    points: ['Create invoices from bookings and print them or save them as PDF', 'Record payments, partial payments and refunds with full history', 'Budget plans and outstanding balances', 'Finance reports you can download as a spreadsheet'],
  },
];

export default function SolutionsPage() {
  return (
    <PublicShell>
      <PublicHero
        eyebrow="SOLUTIONS FOR EVERY ROLE"
        title="One platform, a workspace for each role."
        subtitle="Travelers and each kind of provider get their own workspace, and work together through the same marketplace, requests and bookings."
      />
      <section className="max-w-7xl mx-auto px-6 lg:px-8 pb-16 space-y-5">
        {SOLUTIONS.map(({ id, Icon, role, headline, points }) => (
          <div key={id} id={id} className="scroll-mt-24 bg-white rounded-2xl border border-sandstone/60 p-6 sm:p-8 grid lg:grid-cols-3 gap-6">
            <div className="lg:col-span-1">
              <div className="w-12 h-12 rounded-xl bg-brand-50 flex items-center justify-center mb-4">
                <Icon className="h-6 w-6 text-brand-600" />
              </div>
              <p className="text-[11px] font-bold tracking-[0.14em] text-gold-800">{role.toUpperCase()}</p>
              <p className="font-heading font-bold text-xl text-gray-900 mt-2 leading-snug">{headline}</p>
            </div>
            <div className="lg:col-span-2 grid sm:grid-cols-2 gap-3 content-center">
              {points.map((p) => (
                <div key={p} className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-brand-500 shrink-0 mt-0.5" />
                  <span className="text-[13.5px] text-gray-600 leading-snug">{p}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>
      <CTASection />
    </PublicShell>
  );
}
