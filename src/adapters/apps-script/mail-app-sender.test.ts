import { describe, expect, it, vi } from 'vitest';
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

  const picture = (name: string, ...bytes: number[]) => ({
    name,
    type: 'image/jpeg' as const,
    data: new Uint8Array(bytes),
  });

  it('EC-044 AC-4: puts every picture inside the email under its name', () => {
    const { apps, gmail } = setUp();
    const pictures = [picture('picture1', 0, 127, 128, 255), picture('picture2', 7)];
    expect(handOver(gmail, { ...email, pictures })).toBe('sent');
    const images = Object.entries(apps.emails[0]!.inlineImages!);
    expect(
      images.map(([name, blob]) => [
        name,
        blob.getName(),
        blob.getContentType(),
        new Uint8Array(blob.getBytes()),
      ]),
    ).toEqual(pictures.map(({ name, type, data }) => [name, name, type, data]));
  });

  it('EC-044 AC-4: converts each picture once for all emails', () => {
    const { apps, gmail } = setUp();
    const convert = vi.spyOn(apps.Utilities, 'newBlob');
    const pictures = [picture('picture1', 1), picture('picture2', 2)];
    for (let emails = 0; emails < 3; emails++) gmail.send({ ...email, pictures });
    expect(convert).toHaveBeenCalledTimes(2);
    // Another campaign has other pictures with the same names.
    gmail.send({ ...email, pictures: [picture('picture1', 3)] });
    expect(convert).toHaveBeenCalledTimes(3);
    const bytes = apps.emails.map(({ inlineImages }) =>
      Object.values(inlineImages!).flatMap((blob) => blob.getBytes()),
    );
    expect(bytes).toEqual([[1, 2], [1, 2], [1, 2], [3]]);
  });

  it('EC-044: sends nothing when a picture cannot be converted, and tries again later', () => {
    const { apps, gmail } = setUp();
    vi.spyOn(apps.Utilities, 'newBlob').mockImplementation(() => {
      throw new Error('Something with ana@example.com');
    });
    const withPicture = { ...email, pictures: [picture('picture1', 1)] };
    expect(handOver(gmail, withPicture)).toBe('temporary');
    expect(() => gmail.send(withPicture)).toThrow('A picture could not be put into the email.');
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
