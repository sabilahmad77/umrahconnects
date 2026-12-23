import Link from 'next/link';
import { MessageCircle, Users, BookOpen } from 'lucide-react';
import { PublicShell, PublicHero } from '@/components/public/public-chrome';
import { pageMetadata } from '@/lib/site';

export const metadata = pageMetadata({
  title: 'Social Hub',
  description: 'Meet other travelers and providers on Umrah Connect: posts, groups, connections and messages.',
  path: '/social-preview',
});

export default function SocialPreviewPage(){return <PublicShell><PublicHero eyebrow="SOCIAL HUB" title="Connect & Collaborate." subtitle="Conversations, connections and community alongside your Umrah journey." /><section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6"><div className="grid gap-5 md:grid-cols-3">{[[MessageCircle,'Conversations','Message your connections and keep relevant discussions together.'],[Users,'Connections','Find people and providers, send connection requests and manage your network.'],[BookOpen,'Community posts','Read and share updates from within your account.']].map(([Icon,title,text])=>{const I=Icon as typeof Users;return <div key={String(title)} className="uc-card"><I className="h-6 w-6 text-brand-600" /><h2 className="mt-5 text-lg font-semibold">{String(title)}</h2><p className="mt-2 text-sm leading-6 text-gray-600">{String(text)}</p></div>;})}</div><div className="mt-8 border-y border-sandstone py-8"><h2 className="text-xl font-semibold text-brand-600">Sign in to view your community.</h2><p className="mt-3 max-w-2xl text-sm leading-6 text-gray-600">Posts, groups and messages are visible only to people with an account.</p><div className="mt-5 flex flex-wrap gap-3"><Link href="/login" className="uc-button uc-button-primary">Log in</Link><Link href="/signup" className="uc-button uc-button-secondary">Create an account</Link><Link href="/resources" className="uc-button uc-button-quiet">Read public guides</Link></div></div></section></PublicShell>;}
