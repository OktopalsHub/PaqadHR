import type { EmailSender } from './email-sender';
import { EmailService } from './email.service';

describe('EmailService', () => {
  const build = (hasTemplate = true) => {
    const sender = { send: jest.fn().mockResolvedValue({ success: true, messageId: 'm1' }) };
    const templates = {
      hasTemplate: jest.fn().mockReturnValue(hasTemplate),
      render: jest.fn().mockReturnValue({ subject: 'S', html: '<p>x</p>', text: 'x' }),
    };
    const service = new EmailService(sender as unknown as EmailSender, templates as never);
    return { service, sender };
  };

  it('delegates delivery to the bound sender', async () => {
    const { service, sender } = build();
    const email = { to: 'a@b.co', subject: 'Hi', text: 'Hello' };
    await expect(service.sendEmail(email)).resolves.toEqual({ success: true, messageId: 'm1' });
    expect(sender.send).toHaveBeenCalledWith(email);
  });

  it('rejects an email without a subject or body before calling the sender', async () => {
    const { service, sender } = build();
    expect((await service.sendEmail({ to: 'a@b.co', subject: ' ', text: 'x' })).success).toBe(
      false,
    );
    expect((await service.sendEmail({ to: 'a@b.co', subject: 'Hi' })).success).toBe(false);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('renders a template and sends it, and reports an unknown template without throwing', async () => {
    const ok = build();
    await ok.service.sendTemplateEmail('a@b.co', 'welcome', {});
    expect(ok.sender.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'S' }));
    const missing = build(false);
    const result = await missing.service.sendTemplateEmail('a@b.co', 'nope', {});
    expect(result.success).toBe(false);
    expect(missing.sender.send).not.toHaveBeenCalled();
  });
});
