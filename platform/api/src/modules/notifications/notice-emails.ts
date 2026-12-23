import { emailLocale } from '../auth/auth-emails';
import { EMAIL_FOOTER } from '../mail/email-content';

/**
 * The notices that are also emailed: something the person waits for, must act on, or would miss
 * at a cost. An email can be read by others (a shared mailbox, a phone on a table), so it says
 * what happened and where to look, and never a name, an amount, a reason or a message.
 */
const WORDS = {
  'inquiry-received': {
    en: ['New inquiry on your listing', 'Someone asked about one of your listings.'],
    ar: ['استفسار جديد عن إعلانك', 'وصل استفسار عن أحد إعلاناتك.'],
  },
  'inquiry-answered': {
    en: ['The seller answered your inquiry', 'The seller answered your question about a listing.'],
    ar: ['أجاب البائع عن استفسارك', 'أجاب البائع عن سؤالك حول أحد الإعلانات.'],
  },
  'offer-received': {
    en: ['New offer on your request', 'A provider made an offer on your request.'],
    ar: ['عرض جديد على طلبك', 'قدّم أحد مزودي الخدمة عرضًا على طلبك.'],
  },
  'offer-accepted': {
    en: ['Your offer was accepted', 'The traveler accepted your offer.'],
    ar: ['تم قبول عرضك', 'قبل المسافر عرضك.'],
  },
  'quote-requested': {
    en: ['New quote request', 'An organization asked you for a price.'],
    ar: ['طلب عرض سعر جديد', 'طلبت منك إحدى المؤسسات عرض سعر.'],
  },
  'quote-answered': {
    en: ['You received a quote', 'A seller answered your request for a price.'],
    ar: ['وصلك عرض سعر', 'أجاب أحد البائعين عن طلبك لعرض السعر.'],
  },
  'quote-accepted': {
    en: ['Your quote was accepted', 'The organization that asked for your price accepted it.'],
    ar: ['تم قبول عرض السعر', 'قبلت المؤسسة عرض السعر الذي قدمته.'],
  },
  'booking-new': {
    en: ['New booking to confirm', 'A customer booked one of your listings. Confirm or decline the booking.'],
    ar: ['حجز جديد بانتظار تأكيدك', 'حجز أحد العملاء أحد إعلاناتك. أكّد الحجز أو ارفضه.'],
  },
  'booking-withdrawn': {
    en: ['A customer cancelled a booking', 'A customer cancelled a booking of one of your listings.'],
    ar: ['ألغى أحد العملاء حجزًا', 'ألغى أحد العملاء حجزًا لأحد إعلاناتك.'],
  },
  'booking-confirmed': {
    en: ['Your booking is confirmed', 'Your booking was confirmed.'],
    ar: ['تم تأكيد حجزك', 'تم تأكيد حجزك.'],
  },
  'booking-changed': {
    en: ['Your booking changed', 'The details of your booking changed. Check them before you travel.'],
    ar: ['تغيّر حجزك', 'تغيّرت تفاصيل حجزك. راجعها قبل السفر.'],
  },
  'booking-cancelled': {
    en: ['Your booking is cancelled', 'Your booking was cancelled.'],
    ar: ['تم إلغاء حجزك', 'تم إلغاء حجزك.'],
  },
  'invoice-issued': {
    en: ['You have a new invoice', 'An organization you travel with issued an invoice to you.'],
    ar: ['لديك فاتورة جديدة', 'أصدرت لك مؤسسة تسافر معها فاتورة.'],
  },
  'refund-required': {
    en: ['A payment must be refunded', 'Your organization received money that has to be returned to the payer.'],
    ar: ['دفعة يجب ردها', 'استلمت مؤسستك مبلغًا يجب رده إلى الدافع.'],
  },
  'refund-failed': {
    en: ['A refund did not go through', 'The payment provider could not pay out a refund. The money is back with your organization.'],
    ar: ['تعذّر إتمام استرداد', 'لم يتمكن مزود الدفع من صرف مبلغ مسترد، وعاد المبلغ إلى مؤسستك.'],
  },
  'dispute-opened': {
    en: ['A customer disputed a payment', 'A payer disputed a payment with their bank. Answer it at your payment provider before its deadline.'],
    ar: ['اعترض أحد العملاء على دفعة', 'اعترض أحد الدافعين على دفعة لدى بنكه. قدّم ردك لدى مزود الدفع قبل انتهاء المهلة.'],
  },
  'visa-approved': {
    en: ['Your visa was approved', 'There is good news about your visa application: it was approved.'],
    ar: ['تمت الموافقة على تأشيرتك', 'خبر سار بشأن طلب تأشيرتك: تمت الموافقة عليه.'],
  },
  'visa-update': {
    en: ['Your visa application was updated', 'There is news about your visa application.'],
    ar: ['تحديث على طلب تأشيرتك', 'هناك مستجدات بشأن طلب تأشيرتك.'],
  },
  'passport-expiring': {
    en: ['A passport expires soon', 'At least one traveler of your organization has a passport that expires soon.'],
    ar: ['جواز سفر قارب على الانتهاء', 'لدى مسافر واحد على الأقل في مؤسستك جواز سفر تقترب صلاحيته من الانتهاء.'],
  },
  'visa-expiring': {
    en: ['A visa expires soon', 'At least one visa your organization keeps a record of expires soon.'],
    ar: ['تأشيرة قاربت على الانتهاء', 'تقترب صلاحية تأشيرة واحدة على الأقل من التأشيرات المسجلة لدى مؤسستك من الانتهاء.'],
  },
  'licence-expiring': {
    en: ['A driver’s licence expires soon', 'At least one driver of your organization has a licence that expires soon.'],
    ar: ['رخصة سائق قاربت على الانتهاء', 'لدى سائق واحد على الأقل في مؤسستك رخصة قيادة تقترب صلاحيتها من الانتهاء.'],
  },
  'group-invitation': {
    en: ['You are invited to a trip group', 'You were invited to join a trip group.'],
    ar: ['دعوة إلى مجموعة رحلة', 'تمت دعوتك للانضمام إلى مجموعة رحلة.'],
  },
  'group-changed': {
    en: ['Your trip group’s dates changed', 'The travel dates of a group you are in changed.'],
    ar: ['تغيّرت مواعيد مجموعتك', 'تغيّرت مواعيد السفر لمجموعة أنت عضو فيها.'],
  },
  'group-cancelled': {
    en: ['Your trip group was cancelled', 'A trip group you are in was cancelled.'],
    ar: ['تم إلغاء مجموعتك', 'تم إلغاء مجموعة رحلة أنت عضو فيها.'],
  },
  'organization-approved': {
    en: ['Your organization is verified', 'We verified your organization. Its tools are open now.'],
    ar: ['تم توثيق مؤسستك', 'وثّقنا مؤسستك، وأصبحت أدواتها متاحة الآن.'],
  },
  'organization-changes-needed': {
    en: ['Your verification needs changes', 'We could not verify your organization yet. Open the verification page to see why and send it again.'],
    ar: ['طلب التوثيق يحتاج إلى تعديل', 'لم نتمكن من توثيق مؤسستك بعد. افتح صفحة التوثيق لمعرفة السبب وإعادة الإرسال.'],
  },
  'organization-details-decided': {
    en: ['Your change request was reviewed', 'We reviewed the change you asked for in your organization’s details.'],
    ar: ['تمت مراجعة طلب التغيير', 'راجعنا التغيير الذي طلبته في بيانات مؤسستك.'],
  },
  'organization-suspended': {
    en: ['Your organization’s access is suspended', 'Umrah Connect suspended your organization, so its members cannot use it for now. Write to us through the contact page if you have questions.'],
    ar: ['تم تعليق وصول مؤسستك', 'علّقت Umrah Connect مؤسستك، ولا يستطيع أعضاؤها استخدامها حاليًا. راسلنا عبر صفحة الاتصال إن كانت لديك أسئلة.'],
  },
  'organization-restored': {
    en: ['Your organization is active again', 'Your organization can use Umrah Connect again.'],
    ar: ['عادت مؤسستك إلى العمل', 'تستطيع مؤسستك استخدام Umrah Connect من جديد.'],
  },
  'membership-ended': {
    en: ['You are no longer a member of an organization', 'An administrator removed you from an organization on Umrah Connect. Your own account stays open as a traveler account.'],
    ar: ['لم تعد عضوًا في مؤسسة', 'أزالك أحد المسؤولين من مؤسسة على Umrah Connect. يبقى حسابك مفتوحًا كحساب مسافر.'],
  },
} as const satisfies Record<string, Record<'en' | 'ar', readonly [subject: string, text: string]>>;

export type NoticeEmail = keyof typeof WORDS;

/** What arrives again and again on a good day: one email an hour while the earlier ones are unread. */
export const NEW_WORK: readonly NoticeEmail[] = ['inquiry-received', 'offer-received', 'quote-requested', 'booking-new'];

const COMMON = {
  en: { reference: 'Reference', open: 'See the details after signing in', settings: 'You can choose your notifications in Settings.' },
  ar: { reference: 'المرجع', open: 'اطّلع على التفاصيل بعد تسجيل الدخول', settings: 'يمكنك اختيار إشعاراتك من الإعدادات.' },
} as const;

export function noticeEmail(userLocale: string | null | undefined, key: NoticeEmail, about: { url?: string; reference?: string }) {
  const locale = emailLocale(userLocale);
  const [subject, text] = WORDS[key][locale];
  const common = COMMON[locale];
  return {
    subject,
    text:
      `${text}\n\n` +
      (about.reference ? `${common.reference}: ${about.reference}\n\n` : '') +
      (about.url ? `${common.open}:\n${about.url}\n\n` : '') +
      `${common.settings}\n` +
      EMAIL_FOOTER[locale],
  };
}
