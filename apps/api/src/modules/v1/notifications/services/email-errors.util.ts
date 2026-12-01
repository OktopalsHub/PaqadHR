export function toArrayForLog(to: string | string[]): string {
  const list = Array.isArray(to) ? to : [to];
  const domains = [
    ...new Set(list.map((email) => email.split('@')[1]?.toLowerCase()).filter(Boolean)),
  ];
  return domains.length ? domains.join(',') : 'unknown';
}

export function toUserFacingEmailError(technicalMessage: string): string {
  const lower = technicalMessage.toLowerCase();

  if (lower.includes('not configured') || lower.includes('token cannot be empty')) {
    return 'Email delivery is not set up on this server. Contact your workspace admin.';
  }
  if (lower.includes('sender address') && lower.includes('not verified')) {
    return 'The sender email is not verified for delivery. Your admin needs to verify it in Zeptomail.';
  }
  if (lower.includes('credit exhausted') || lower.includes('quota')) {
    return 'Email sending limit reached. Try again later or contact support.';
  }
  if (lower.includes('subject is required') || lower.includes('subject cannot be empty')) {
    return 'Could not send the email because the message subject was missing.';
  }
  if (lower.includes('body is required')) {
    return 'Could not send the email because the message body was empty.';
  }
  if (lower.includes('timeout') || lower.includes('network error')) {
    return 'Email service timed out. Try resending in a moment.';
  }

  const cleaned = technicalMessage
    .replace(/^Zeptomail API error \(\d+\)(?:\s*\[[^\]]+\])?:\s*/i, '')
    .replace(/\s*\(request_id:[^)]+\)\s*$/i, '')
    .trim();

  if (!cleaned || cleaned.toLowerCase() === 'unknown error') {
    return 'We could not send the invite email. Try resend from Invitations, or contact support if it keeps failing.';
  }

  if (/^TM_\d+/i.test(cleaned) || cleaned.length > 140) {
    return 'We could not send the invite email. Try resend from Invitations.';
  }

  return cleaned;
}
