import { describe, expect, it } from 'vitest';
import type { EmailMessage } from '../../modules/sending/email-sender.ts';
import { handOver } from '../../modules/sending/hand-over.ts';
import { FakeAppsScript } from '../fakes/fake-apps-script.ts';
import { MailAppSender } from './mail-app-sender.ts';

const email: EmailMessage = {
  to: 'ana@example.com',
  senderName: 'Example Shop',
  subject: 'Hello Ana',
  html: '<p>Hi Ana</p>',
  text: 'Hi Ana',
};
const setUp = (mailProblem?: Error) => {
  const apps = new FakeAppsScript();
  apps.mailProblem = mailProblem;
  return { apps, gmail: new MailAppSender(apps) };
};

describe('MailAppSender', () => {
  it('EC-026: hands over every part of an email', () => {
    const { apps, gmail } = setUp();
    expect(handOver(gmail, { ...email, pictures: [] })).toBe('sent');
    expect(apps.emails).toEqual([
      {
        to: 'ana@example.com',
        name: 'Example Shop',
        subject: 'Hello Ana',
        body: 'Hi Ana',
        htmlBody: '<p>Hi Ana</p>',
      },
    ]);
  });

  it.each([
    ['the daily limit', 'Service invoked too many times for one day: email.', 'limit-reached'],
    ['an invalid address', 'Invalid email: ana@example.com', 'failed'],
    ['an unknown problem', 'Something new with ana@example.com', 'uncertain'],
  ])('EC-026, AC-5, AC-6: reports %s without private details', (_name, message, result) => {
    const { apps, gmail } = setUp(new Error(message));
    expect(handOver(gmail, email)).toBe(result);
    expect(() => gmail.send(email)).toThrow(/^(?!.*(ana|Ana)).+$/);
    expect(apps.emails).toEqual([]);
  });

  it('EC-026: refuses an email with pictures instead of losing them', () => {
    const { apps, gmail } = setUp();
    const picture = { name: 'picture1', type: 'image/jpeg' as const, data: new Uint8Array([1]) };
    expect(handOver(gmail, { ...email, pictures: [picture] })).toBe('failed');
    expect(() => gmail.send({ ...email, pictures: [picture] })).toThrow(
      'Pictures cannot be sent yet.',
    );
    expect(apps.emails).toEqual([]);
  });

  it('EC-026: tells how many emails are left', () => {
    const { apps, gmail } = setUp();
    apps.emailsLeft = 20;
    expect(gmail.emailsLeft()).toBe(20);
  });

  it('EC-026: reports when Gmail does not tell how many emails are left', () => {
    const { gmail } = setUp(new Error('No permission for ana@example.com'));
    expect(() => gmail.emailsLeft()).toThrow(
      expect.objectContaining({
        problem: 'no-email-count',
        message: 'Gmail did not tell how many emails are left today.',
      }),
    );
  });
});
