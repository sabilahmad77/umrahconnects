/**
 * The company behind the app, shown in Settings and on the sign-in screens.
 * Keep in step with apps/web/lib/company.ts, which records where each detail was published.
 */
export const COMPANY = {
  legalName: 'VentraM Software Development FZCO',
  address: 'DSO-IFZA, IFZA Properties, Dubai Silicon Oasis, Dubai, United Arab Emirates',
  email: 'info@ventramgroup.com',
} as const;

export const PRODUCT_OF = `A product of ${COMPANY.legalName}`;
