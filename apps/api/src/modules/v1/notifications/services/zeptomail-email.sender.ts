import { Injectable, Logger } from '@nestjs/common';
import { SendMailClient } from 'zeptomail';

import { toUserFacingEmailError } from './email-errors.util';
import { EmailSender } from './email-sender';
import type { EmailData, EmailSendResult } from './email.types';

/** The endpoint shown in the ZeptoMail Mail Agent's SDK snippet; set ZEPTOMAIL_API_URL to override. */
export const DEFAULT_ZEPTOMAIL_API_URL = 'https://cpaas.zoho.com/v1.1/email';

type ZeptomailErrorBody = {
  error?: {
    code?: string;
    message?: string;
    request_id?: string;
    details?: Array<{ code?: string; message?: string; target?: string }>;
  };
  message?: string;
  request_id?: string;
  rawBody?: string;
};

type ZeptomailSendPayload = {
  from: { address: string; name: string };
  to: Array<{ email_address: { address: string; name: string } }>;
  subject: string;
  htmlbody?: string;
  textbody?: string;
  reply_to?: Array<{ address: string; name: string }>;
  attachments?: Array<{ name: string; content: string; mime_type?: string }>;
};

export function buildZeptomailPayload(
  emailData: EmailData,
  defaultFromEmail: string,
): ZeptomailSendPayload {
  const toArray = Array.isArray(emailData.to) ? emailData.to : [emailData.to];
  const payload: ZeptomailSendPayload = {
    from: {
      address: emailData.from || defaultFromEmail,
      name: 'PaqadHR',
    },
    to: toArray.map((email) => ({
      email_address: {
        address: email,
        name: email.split('@')[0] || email,
      },
    })),
    subject: emailData.subject,
  };
  if (emailData.html?.trim()) {
    payload.htmlbody = emailData.html;
  }
  if (emailData.text?.trim()) {
    payload.textbody = emailData.text;
  }

  if (emailData.replyTo) {
    payload.reply_to = [
      { address: emailData.replyTo, name: emailData.replyTo.split('@')[0] || 'Reply' },
    ];
  }

  if (emailData.attachments?.length) {
    payload.attachments = emailData.attachments.map((att) => ({
      name: att.filename,
      content: Buffer.isBuffer(att.content) ? att.content.toString('base64') : att.content,
      mime_type: att.contentType,
    }));
  }

  return payload;
}

export function formatZeptomailError(status: number, result: ZeptomailErrorBody): string {
  const error = result.error;
  const detailMessages =
    error?.details
      ?.map((detail) => {
        const parts = [detail.message, detail.target ? `(${detail.target})` : ''].filter(Boolean);
        return parts.join(' ');
      })
      .filter(Boolean) ?? [];

  const message =
    error?.message ||
    detailMessages.join('; ') ||
    result.message ||
    result.rawBody ||
    'Unknown error';

  const code = error?.code ? ` [${error.code}]` : '';
  const requestId = error?.request_id || result.request_id;
  const requestSuffix = requestId ? ` (request_id: ${requestId})` : '';

  return `Zeptomail API error (${status})${code}: ${message}${requestSuffix}`;
}

export function formatZeptomailSdkError(error: unknown, status = 500): string {
  if (error && typeof error === 'object' && 'error' in error) {
    return formatZeptomailError(status, error as ZeptomailErrorBody);
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Recipients are PII and must not reach the log verbatim. Keep only the domain so a
 * delivery failure can still be traced to a provider (Gmail, Outlook, ...).
 */
@Injectable()
export class ZeptomailEmailSender extends EmailSender {
  private readonly logger = new Logger(ZeptomailEmailSender.name);
  private readonly defaultFromEmail: string;
  private readonly mailClient: SendMailClient | null;

  constructor() {
    super();
    const apiKey = process.env.ZEPTOMAIL_API_KEY || '';
    this.defaultFromEmail = process.env.DEFAULT_FROM_EMAIL || 'noreply@paqadhr.com';
    const apiUrl = process.env.ZEPTOMAIL_API_URL?.trim() || DEFAULT_ZEPTOMAIL_API_URL;
    this.mailClient = apiKey ? new SendMailClient({ url: apiUrl, token: apiKey }) : null;
    if (!apiKey) this.logger.warn('ZEPTOMAIL_API_KEY not configured');
  }

  async send(emailData: EmailData): Promise<EmailSendResult> {
    if (!this.mailClient) {
      this.logger.warn('ZEPTOMAIL_API_KEY not configured');
      return { success: false, error: toUserFacingEmailError('Zeptomail API key not configured') };
    }
    try {
      const payload = buildZeptomailPayload(emailData, this.defaultFromEmail);
      const result = (await this.mailClient.sendMail(payload)) as {
        data?: Array<{ message_id?: string }>;
        request_id?: string;
      };
      return {
        success: true,
        messageId: result.data?.[0]?.message_id || result.request_id || 'unknown',
      };
    } catch (error) {
      const status =
        error && typeof error === 'object' && 'status' in error
          ? Number((error as { status?: number }).status) || 500
          : 500;
      const errorMessage = formatZeptomailSdkError(error, status);
      this.logger.warn(`Email send failed: ${errorMessage}`);
      return { success: false, error: toUserFacingEmailError(errorMessage) };
    }
  }
}
