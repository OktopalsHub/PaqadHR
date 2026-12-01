import { Injectable, Logger, NotFoundException } from '@nestjs/common';

import { toArrayForLog, toUserFacingEmailError } from './email-errors.util';
import { EmailSender } from './email-sender';
import { EmailTemplateService } from './email-template.service';
import type { EmailData, EmailSendResult } from './email.types';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    private readonly sender: EmailSender,
    private readonly emailTemplateService: EmailTemplateService,
  ) {}

  async sendEmail(emailData: EmailData): Promise<EmailSendResult> {
    if (!emailData.subject?.trim()) {
      return { success: false, error: toUserFacingEmailError('Email subject is required') };
    }
    if (!emailData.html?.trim() && !emailData.text?.trim()) {
      return { success: false, error: toUserFacingEmailError('Email body is required') };
    }
    return this.sender.send(emailData);
  }

  async sendBulkEmails(emails: EmailData[]): Promise<EmailSendResult[]> {
    const results = await Promise.allSettled(emails.map((email) => this.sendEmail(email)));
    return results.map((result) =>
      result.status === 'fulfilled'
        ? result.value
        : { success: false, error: result.reason?.message || 'Unknown error' },
    );
  }

  async sendTemplateEmail(
    to: string | string[],
    templateKey: string,
    variables: Record<string, unknown>,
    options?: { from?: string; replyTo?: string; subject?: string },
  ): Promise<EmailSendResult> {
    try {
      if (!this.emailTemplateService.hasTemplate(templateKey)) {
        throw new NotFoundException(`Template '${templateKey}' not found`);
      }
      const rendered = this.emailTemplateService.render(templateKey, variables);
      const result = await this.sendEmail({
        to,
        subject: options?.subject || rendered.subject,
        html: rendered.html,
        text: rendered.text,
        from: options?.from,
        replyTo: options?.replyTo,
      });
      // Providers report failures in the result rather than throwing; log so a caller that
      // ignores the result still leaves a trace.
      if (!result.success) {
        this.logger.warn(
          `Failed to send template email '${templateKey}' to ${toArrayForLog(to)}: ${
            result.error ?? 'unknown error'
          }`,
        );
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Failed to send template email '${templateKey}': ${message}`);
      return { success: false, error: message };
    }
  }
}
