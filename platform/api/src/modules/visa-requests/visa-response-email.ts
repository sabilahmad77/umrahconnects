import { EMAIL_FOOTER } from '../mail/email-content';

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The staff member's own words, framed so the requester knows who wrote and about which request. */
export function visaResponseEmail(organization: string, ticketNumber: string, subject: string, body: string) {
  const from = oneLine(organization);
  return {
    subject: `${from} replied to your visa request ${ticketNumber}`,
    text:
      `${from} replied to your visa request ${ticketNumber} (${oneLine(subject)}):\n\n` +
      `${body}\n\n` +
      `To answer, contact ${from} directly and mention ${ticketNumber}.\n${EMAIL_FOOTER.en}`,
  };
}
