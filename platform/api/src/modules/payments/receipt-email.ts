import { formatMoney } from '../../common/display';
import { emailLocale, formatInZone } from '../auth/auth-emails';
import { EMAIL_FOOTER } from '../mail/email-content';
import type { BookingReceipt } from './receipts.service';

export type ReceiptReason = 'payment' | 'refund' | 'refund-failed';

const WORDS = {
  en: {
    subject: { payment: 'Payment receipt', refund: 'Refund receipt', 'refund-failed': 'A refund did not go through' },
    intro: {
      payment: 'Your payment was received.',
      refund: 'A refund was made to you. Your bank can take several days to show it.',
      'refund-failed': 'A refund we told you about could not be paid out. Contact the seller, who can make it again.',
    },
    seller: 'Seller', booking: 'Booking', reference: 'Booking reference', people: 'People', amount: 'Amount', price: 'Booking price',
    PAYMENT: 'Payment', HELD_PAYMENT: 'Payment on hold, not used for the booking', REFUND: 'Refund', REFUND_FAILED: 'Refund that failed', DISPUTE_LOST: 'Returned by your bank after a dispute',
    paid: 'Paid after refunds', open: 'See and print this receipt', note: 'This is a payment receipt, not a tax invoice.',
  },
  ar: {
    subject: { payment: 'إيصال دفع', refund: 'إيصال استرداد', 'refund-failed': 'تعذّر إتمام استرداد' },
    intro: {
      payment: 'تم استلام دفعتك.',
      refund: 'تم رد مبلغ إليك. قد يستغرق ظهوره لدى بنكك عدة أيام.',
      'refund-failed': 'تعذّر صرف مبلغ مسترد أبلغناك به. تواصل مع البائع ليعيد إجراءه.',
    },
    seller: 'البائع', booking: 'الحجز', reference: 'مرجع الحجز', people: 'عدد الأشخاص', amount: 'المبلغ', price: 'سعر الحجز',
    PAYMENT: 'دفعة', HELD_PAYMENT: 'دفعة معلّقة لم تُستخدم للحجز', REFUND: 'مبلغ مسترد', REFUND_FAILED: 'استرداد لم يكتمل', DISPUTE_LOST: 'مبلغ أعاده بنكك بعد اعتراض',
    paid: 'المدفوع بعد الاسترداد', open: 'عرض هذا الإيصال وطباعته', note: 'هذا إيصال دفع وليس فاتورة ضريبية.',
  },
} as const;

/** One line of user-written text: a line break in a name must not start a line of its own. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The receipt as an email in the traveler's language, about one payment or refund and the state after it. */
export function receiptEmail(
  user: { locale?: string | null; timezone?: string | null },
  receipt: BookingReceipt,
  event: { reason: ReceiptReason; amountCents: number; currency: string },
  link: string,
) {
  const locale = emailLocale(user.locale);
  const w = WORDS[locale];
  const seller = receipt.seller.organizationName && receipt.seller.organizationName !== receipt.seller.name
    ? `${receipt.seller.name} (${receipt.seller.organizationName})`
    : receipt.seller.name;
  const lines = receipt.entries.map(
    (e) => `${formatInZone(new Date(e.at), locale, user.timezone)}: ${w[e.kind]}, ${formatMoney(e.currency, e.amountCents)}`,
  );
  return {
    subject: `${w.subject[event.reason]}: ${formatMoney(event.currency, event.amountCents)}, ${receipt.reference}`,
    text:
      `${w.intro[event.reason]}\n\n` +
      `${w.amount}: ${formatMoney(event.currency, event.amountCents)}\n` +
      `${w.seller}: ${oneLine(seller)}\n` +
      `${w.booking}: ${oneLine(receipt.listingName)}\n` +
      `${w.reference}: ${receipt.reference}\n` +
      `${w.people}: ${receipt.partySize}\n\n` +
      `${lines.join('\n')}\n\n` +
      `${w.price}: ${formatMoney(receipt.currency, receipt.totalCents)}\n` +
      `${w.paid}: ${formatMoney(receipt.currency, receipt.paidCents)}\n\n` +
      `${w.open}:\n${link}\n\n` +
      `${w.note}\n` +
      EMAIL_FOOTER[locale],
  };
}
