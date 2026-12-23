'use client';

import Link from 'next/link';
import { ArrowRight, CheckCircle2, Circle } from 'lucide-react';
import { useCapabilities } from '@/hooks/use-capabilities';

export interface GettingStartedStep {
  title: string;
  detail: string;
  href: string;
  /** Known from the figures the page already loaded; left out when the page cannot tell. */
  done?: boolean;
}

/** What a new organization does first, shown on its dashboard until it has something to work on. */
export function GettingStarted({ title, steps }: { title: string; steps: GettingStartedStep[] }) {
  const { canOpen } = useCapabilities();
  return (
    <section aria-labelledby="getting-started" className="border-l-4 border-brand-500 bg-white p-5">
      <h2 id="getting-started" className="text-base font-semibold text-gray-900">{title}</h2>
      <ol className="mt-3 divide-y divide-gray-100">
        {steps.filter((step) => canOpen(step.href)).map((step) => (
          <li key={step.title}>
            <Link href={step.href} className="flex min-h-11 items-center gap-3 rounded-lg px-1 py-3 hover:bg-brand-50">
              {step.done
                ? <CheckCircle2 aria-hidden="true" className="h-5 w-5 shrink-0 text-green-700" />
                : <Circle aria-hidden="true" className="h-5 w-5 shrink-0 text-gray-500" />}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-gray-900">{step.title}{step.done && <span className="font-normal text-gray-600"> · done</span>}</span>
                <span className="block text-sm text-gray-600">{step.detail}</span>
              </span>
              <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-brand-700" />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
