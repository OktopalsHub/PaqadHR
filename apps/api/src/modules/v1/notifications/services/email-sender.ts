import type { EmailData, EmailSendResult } from './email.types';

/**
 * Delivery port for transactional email. Bind a concrete provider with
 * `{ provide: EmailSender, useClass: ... }`; callers depend on `EmailService`, never on a vendor.
 * Implementations report failures in the result instead of throwing.
 */
export abstract class EmailSender {
  abstract send(email: EmailData): Promise<EmailSendResult>;
}
