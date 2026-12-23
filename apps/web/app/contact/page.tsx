import { Mail, MessageSquare, Building2, LifeBuoy } from 'lucide-react';
import { PublicShell, PublicHero } from '@/components/public/public-chrome';
import { InquiryForm } from '@/components/public/inquiry-form';
import { COMPANY } from '@/lib/company';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Contact us',
  description: 'Ask a question, request a demo or get support from the Umrah Connect team.',
  path: '/contact',
});

const VARIANTS: Record<string, { eyebrow: string; title: string; subtitle: string; type: 'CONTACT' | 'DEMO' | 'SUPPORT'; Icon: any }> = {
  demo: { eyebrow: 'REQUEST A DEMO', title: 'See Umrah Connect in action.', subtitle: 'Tell us about your operation and we’ll set up a personalized walkthrough of the platform.', type: 'DEMO', Icon: Building2 },
  sales: { eyebrow: 'TALK TO SALES', title: 'Let’s find the right plan for you.', subtitle: 'Share a few details and our team will help you get set up with the right plan and onboarding.', type: 'CONTACT', Icon: MessageSquare },
  support: { eyebrow: 'CONTACT SUPPORT', title: 'We’re here to help.', subtitle: 'Describe what you need help with and our support team will get back to you.', type: 'SUPPORT', Icon: LifeBuoy },
  default: { eyebrow: 'CONTACT US', title: 'Get in touch.', subtitle: 'Questions, feedback or partnership ideas — send us a message and we’ll respond as soon as we can.', type: 'CONTACT', Icon: Mail },
};

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const key = ((await searchParams).type ?? 'default').toLowerCase();
  const v = VARIANTS[key] ?? VARIANTS.default;
  return (
    <PublicShell>
      <PublicHero eyebrow={v.eyebrow} title={v.title} subtitle={v.subtitle} />
      <section className="max-w-2xl mx-auto px-6 lg:px-8 pb-16">
        <InquiryForm
          type={v.type}
          fields={['name', 'email', 'phone', 'company', 'subject', 'message']}
          cta={v.type === 'DEMO' ? 'Request demo' : v.type === 'SUPPORT' ? 'Submit support request' : 'Send message'}
          metadata={{ source: key }}
        />
        <div className="mt-6 flex items-center justify-center gap-2 text-[13px] text-gray-600">
          <Mail className="h-4 w-4" /> Prefer email? Reach us at <a href={`mailto:${COMPANY.email}`} className="text-brand-600 font-medium underline">{COMPANY.email}</a>
        </div>
        <p className="mt-2 text-center text-[13px] text-gray-600">{COMPANY.legalName}, {COMPANY.address}</p>
      </section>
    </PublicShell>
  );
}
