import { Sparkles } from 'lucide-react';
import { PublicShell, PublicHero } from '@/components/public/public-chrome';
import { InquiryForm } from '@/components/public/inquiry-form';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Careers',
  description: 'Work with the team behind Umrah Connect. No roles are open right now, but you can tell us about yourself.',
  path: '/careers',
});

export default function CareersPage() {
  return (
    <PublicShell>
      <PublicHero eyebrow="CAREERS" title="Work with us." subtitle="No roles are open right now. If you would like to work on Umrah Connect, tell us about yourself and we will keep your details for when one opens." />
      <section className="max-w-2xl mx-auto px-6 lg:px-8 pb-16">
        <div className="text-center mb-6">
          <div className="inline-flex items-center gap-2 text-[12px] font-semibold text-gold-800 bg-gold-50 px-3 py-1.5 rounded-full">
            <Sparkles className="h-3.5 w-3.5" /> Open application
          </div>
          <h2 className="font-heading font-bold text-2xl text-gray-900 mt-3">Register your interest</h2>
          <p className="text-[14px] text-gray-600 mt-2">Tell us about yourself and how you&apos;d like to contribute. We&apos;ll reach out when a matching opportunity opens.</p>
        </div>
        <InquiryForm
          type="CAREERS"
          fields={['name', 'email', 'subject', 'message']}
          cta="Submit application"
          metadata={{ source: 'careers' }}
          successText="Thank you for your interest in Umrah Connect. We've saved your details and will be in touch when a matching role opens."
        />
      </section>
    </PublicShell>
  );
}
