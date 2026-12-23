// The guides on /resources. Travel and visa rules change: each rule here has a source below the
// article, read on the date in `checked`. Product steps must match the menus in workspace-access.ts.

export interface Article {
  slug: string;
  category: string;
  title: string;
  intro: string;
  minutes: number;
  sections: { h: string; p: string[] }[];
  /** When the rules were last read at the sources. Only for articles that state official rules. */
  checked?: string;
  sources?: { label: string; url: string }[];
}

export const ARTICLES: Article[] = [
  {
    slug: 'best-times-to-visit-rawdah',
    category: 'Travel guidance',
    title: 'Visiting the Rawdah in Madinah: permits and hours',
    minutes: 3,
    intro:
      'The Rawdah ash-Sharifah lies between the Prophet’s ﷺ minbar and his home. Entry needs a permit and a time slot, so it is worth planning before you travel.',
    checked: '23 December 2026',
    sources: [
      { label: 'Ministry of Hajj and Umrah: Rawdah permit service', url: 'https://haj.gov.sa/en/E-Services/Permit-to-Visit-Al-Rawdah-Al-Sharifiyah-for-Men?sc_lang=en' },
      { label: 'Siasat Daily: new timings and permit rules, December 2025', url: 'https://www.siasat.com/saudi-arabia-announces-new-timings-permit-rules-for-riyazul-jannah-visits-3309025/amp/' },
    ],
    sections: [
      { h: 'Book a permit in Nusuk', p: [
        'Permits are issued in the official Nusuk app. You choose a date and time from the slots that are free. Men and women have separate permits.',
        'As announced in December 2025, one person can get a permit once every 365 days. An “instant track” in the app may offer another visit when you are close to the Prophet’s Mosque.',
      ]},
      { h: 'Visiting hours', p: [
        'Hours announced in December 2025, Saturday to Thursday. Women: after Fajr until 11 am, and after Isha until 2 am. Men: 2 am until Fajr, and 11:20 am until Isha.',
        'On Fridays. Women: after Fajr until 9 am, and after Isha until 2 am. Men: 2 am until Fajr, 9:20 am to 11:20 am, and after Jumu‘ah until Isha.',
        'Hours change, especially in Ramadan and around Hajj. The time on your permit is the one that counts.',
      ]},
      { h: 'On the day', p: [
        'Arrive 15 to 30 minutes early with the QR code of your permit ready. Travel light and follow the staff’s directions.',
        'Each group has about 10 to 15 minutes inside, so decide beforehand what you want to pray.',
      ]},
      { h: 'If you lead a group', p: [
        'Every pilgrim needs their own permit. Collect names and preferred times early, and expect men and women to go at different hours.',
      ]},
    ],
  },
  {
    slug: 'umrah-packing-checklist',
    category: 'Pilgrim tips',
    title: 'A complete packing checklist for Umrah',
    minutes: 5,
    intro:
      'Pack for worship first, tourism second. This checklist covers what you are likely to use in Makkah and Madinah, and what you can leave at home.',
    sections: [
      { h: 'Documents & money', p: [
        'Passport valid for at least six months, visa and Nusuk permits, hotel and transport confirmations (offline copies), meningitis vaccination certificate, travel insurance, and a card that works internationally plus some Saudi riyals in cash for small purchases.',
      ]},
      { h: 'Ihram & clothing', p: [
        'Men: two ihram sets (one to wear, one spare), a money belt that works with ihram, and unstitched-friendly sandals. Women: loose, modest clothing in breathable fabric; no face covering during ihram.',
        'Outside ihram: light cotton clothing, a sweater for cold hotel and Haram air-conditioning, and very comfortable walking shoes because you will walk a lot.',
      ]},
      { h: 'Health & comfort', p: [
        'Unscented soap and moisturiser (scent-free is required in ihram), regular medications in original packaging, blister plasters, painkillers, rehydration salts, and a small umbrella for shade.',
        'A collapsible prayer mat, a lightweight bag for shoes inside the Haram, and a refillable water bottle cover most day-to-day needs.',
      ]},
      { h: 'What to skip', p: [
        'Bulky luggage, valuables, and elaborate electronics. Laundry services are easy to find near both Harams, so you do not need clothes for every day.',
      ]},
    ],
  },
  {
    slug: 'operators-reduce-booking-errors',
    category: 'For operators',
    title: 'Fewer booking errors with one record for each pilgrim',
    minutes: 4,
    intro:
      'When the same pilgrim is written down in a chat, a spreadsheet and a paper folder, every copy is a chance for a mistake. Keeping one record removes most of the copying.',
    sections: [
      { h: 'Where mistakes creep in', p: [
        'Passport numbers retyped from photos, names spelled differently across visa and hotel lists, room allocations edited in one sheet but not the other, and payment status tracked in someone’s head. Each looks small until someone is standing at the airport desk.',
      ]},
      { h: 'One record, many views', p: [
        'The fix is structural: capture the pilgrim once, then let bookings, visas, hotel rooming lists and invoices all reference that one record. In Umrah Connect the pilgrim’s record holds the passport details and documents, and bookings, visa applications and groups point to that record.',
      ]},
      { h: 'Status that means something', p: [
        'Replace “I think they paid” with what is recorded: payments on the invoice, the stage of the visa application, and the documents on file. The dashboard counts those records.',
      ]},
      { h: 'Start small', p: [
        'Take one upcoming group all the way through, from pilgrims to booking, invoice and payments, before you move everything else.',
      ]},
    ],
  },
  {
    slug: 'nusuk-masar-visa-requirements',
    category: 'Visa & compliance',
    title: 'Umrah visas, Nusuk and Masar: what to prepare',
    minutes: 4,
    intro:
      'Nusuk is the official platform for pilgrims. Nusuk Masar is the one used by the companies and agents that serve them. This is what each side should have ready.',
    checked: '23 December 2026',
    sources: [
      { label: 'Saudi Ministry of Health: health requirements for Umrah, 1447H (2026)', url: 'https://www.moh.gov.sa/en/HealthAwareness/Pilgrims-Health/Documents/Health-Regulations-Umrah-EN.pdf' },
      { label: 'Gulf News: hotel contracts on Nusuk Masar, June 2025', url: 'https://gulfnews.com/world/gulf/saudi/no-umrah-visa-without-approved-hotel-booking-on-nusuk-masar-1.500163540' },
      { label: 'HalalBooking: Umrah visa guide 2026', url: 'https://halalbooking.com/en/umrah/plan/visa-guide' },
    ],
    sections: [
      { h: 'Accommodation comes first', p: [
        'Since June 2025, companies and foreign agents must record their pilgrims’ accommodation contracts on Nusuk Masar before an Umrah visa is issued, using hotels licensed by the Ministry of Tourism.',
      ]},
      { h: 'Documents for each pilgrim', p: [
        'A passport valid for at least six months, a clear scan of its photo page, and names spelled exactly as in the machine-readable lines at the bottom of that page.',
        'A meningitis (ACYW) vaccination certificate. The Saudi Ministry of Health asks for it from everyone coming for Umrah, given at least 10 days before arrival. A conjugate vaccine counts for five years and a polysaccharide vaccine for three. If the certificate does not name the type, it counts for three.',
        'Rules differ by nationality and visa type, and they change. Check Nusuk or the Saudi mission in your country before you pay for travel.',
      ]},
      { h: 'For group files', p: [
        'Collect passports and photos when the booking is made, not when the visa is due. A group moves at the speed of its slowest document.',
      ]},
      { h: 'What Umrah Connect does', p: [
        'Visa & Compliance keeps each application with its documents and status, from draft to approved or rejected, and records the reason for a rejection. It is not connected to Nusuk or Masar: you submit on the official portals and record the result here.',
      ]},
    ],
  },
  {
    slug: 'operator-onboarding-guide',
    category: 'Onboarding',
    title: 'Getting started as an operator on Umrah Connect',
    minutes: 6,
    intro:
      'From an empty workspace to your first invoiced booking in five steps. The order matters, because each step uses the one before it.',
    sections: [
      { h: '1 · Set up your workspace', p: [
        'Sign up as an Umrah Operator / Agency. Other organizations cannot see your pilgrims, bookings or finances. Send your business documents for verification on the onboarding page. You can start working once we approve them.',
      ]},
      { h: '2 · Create your packages', p: [
        'Under My CRM → Packages, add what you sell: name, trip type, duration and price for an adult. You choose a package when you create a booking, so do this first.',
      ]},
      { h: '3 · Load your pilgrims', p: [
        'Add pilgrims with passport details and documents. Keep each pilgrim’s status up to date, from lead to returned, because the dashboard counts them.',
      ]},
      { h: '4 · Book and invoice', p: [
        'Create a booking, attach pilgrims, select the package, then generate the invoice from the booking. Record payments as they arrive — the invoice shows what is paid and what is still due.',
      ]},
      { h: '5 · Coordinate supply', p: [
        'Use Hotels, Transport and Visa & Compliance for your own inventory, and the shared Marketplace to find or offer services. You can answer a request with an offer, and an accepted offer can become a booking.',
      ]},
    ],
  },
  {
    slug: 'hotel-listing-guide',
    category: 'Hotels',
    title: 'Listing your hotel on the marketplace',
    minutes: 4,
    intro:
      'A good listing says how far the hotel is from the Haram, which rooms it has and what a night costs. This is how to publish yours.',
    sections: [
      { h: 'Complete the hotel profile first', p: [
        'In My Hotels & Rooms, create the property with its city, address, star rating and distance from the Haram.',
      ]},
      { h: 'Define room types honestly', p: [
        'Add each room type with capacity and base price. If you have quad or quint rooms, list them as such rather than as “triple + extra bed”, so that group organizers can find them.',
      ]},
      { h: 'Publish to the marketplace', p: [
        'Create a marketplace listing per sellable unit (e.g. “Deluxe Room — 200m from Haram”). Set price, currency and a clear description of what is included (breakfast, shuttle, view). Published listings appear in the marketplace, also for visitors without an account.',
      ]},
      { h: 'Respond to requests fast', p: [
        'Operators post requests with dates and group sizes. Reply with a firm price and say how long it holds.',
      ]},
    ],
  },
  {
    slug: 'fleet-management-guide',
    category: 'Transport',
    title: 'Managing fleet, drivers and routes',
    minutes: 4,
    intro:
      'Nobody remembers a smooth transfer, and everyone remembers a missed one. With vehicles, drivers and routes set up beforehand, planning a day takes little work.',
    sections: [
      { h: 'Register the fleet', p: [
        'Add each vehicle with its real type (bus sizes, van, private car) and seat capacity. The capacity tells you whether a group fits, so do not leave it out.',
      ]},
      { h: 'Drivers and documents', p: [
        'Keep driver records current: licence class and expiry, phone number, and language notes. Umrah Connect shows when a licence is about to expire.',
      ]},
      { h: 'Routes as reusable products', p: [
        'Define your standard runs once — Jeddah Airport → Makkah, Makkah ↔ Madinah, Ziyarah circuits — with duration and price. An assignment is then a route, a vehicle, a driver and a time.',
      ]},
      { h: 'On operation day', p: [
        'Work from the assignments list, not memory: vehicle, driver phone, pickup point, group size. Share the driver contact with the group leader the evening before.',
      ]},
    ],
  },
  {
    slug: 'invoices-payments-reconciliation',
    category: 'Finance',
    title: 'Invoices, payments and refunds',
    minutes: 5,
    intro:
      'A deposit here, a cash payment there, and by departure week nobody is sure who still owes what. Recording every payment on its invoice keeps the answer in one place.',
    sections: [
      { h: 'Invoice from the booking', p: [
        'Generate the invoice directly from the booking so that the amount and currency match it. You can print the invoice or save it as a PDF for the customer.',
      ]},
      { h: 'Record every payment, however small', p: [
        'Each deposit or instalment goes in with amount, method and reference. The invoice then derives its own state: Draft/Sent → Partially Paid → Paid when the running total reaches the invoice amount. A payment larger than the balance is refused.',
      ]},
      { h: 'See who still owes', p: [
        'Filter the invoices by “partially paid” or “overdue” before each departure. Each one shows the exact amount that is still due.',
      ]},
      { h: 'Refunds and cancellations', p: [
        'Cancel or void invoices rather than deleting them, and record refunds against the original payment so that the history stays complete.',
      ]},
    ],
  },
];

export const getArticle = (slug: string) => ARTICLES.find((a) => a.slug === slug);
