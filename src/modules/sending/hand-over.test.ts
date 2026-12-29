import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../adapters/fakes/fake-gmail.ts';
import {
  DailyLimitError,
  FailedSendError,
  TemporarySendError,
  type EmailMessage,
} from './email-sender.ts';
import { handOver, readMailError } from './hand-over.ts';

const email: EmailMessage = {
  to: 'ana@example.com',
  senderName: 'Example Shop',
  subject: 'Hello',
  html: '<p>Hi Ana</p>',
  text: 'Hi Ana',
};
const resultOf = (error: unknown) =>
  handOver(
    {
      send: () => {
        throw error;
      },
    },
    email,
  );
/** What an error with this text of Google leads to. */
const resultFor = (message: string) => resultOf(readMailError(new Error(message)));

describe('handOver', () => {
  it('EC-026: hands over an email once', () => {
    const gmail = new FakeGmail(new FakeClock());
    expect(handOver(gmail, email)).toBe('sent');
    expect(gmail.sent).toMatchObject([email]);
  });

  it('EC-026, AC-5: tells the results apart', () => {
    expect(resultOf(new DailyLimitError())).toBe('limit-reached');
    expect(resultOf(new TemporarySendError())).toBe('temporary');
    expect(resultOf(new FailedSendError())).toBe('failed');
    expect(resultOf(new Error('Something else'))).toBe('uncertain');
    expect(resultOf(undefined)).toBe('uncertain');
  });

  it('EC-026: is uncertain when the program breaks after Gmail accepted the email', () => {
    const gmail = new FakeGmail(new FakeClock());
    gmail.crashAfterNextSend();
    expect(handOver(gmail, email)).toBe('uncertain');
    expect(gmail.sent).toHaveLength(1);
  });
});

describe('readMailError', () => {
  it.each([
    ['Service invoked too many times for one day: email.', 'limit-reached'],
    ['Service invoked too many times for one day: email', 'limit-reached'],
    ['Service invoked too many times: Email.', 'limit-reached'],
    ['Exception: Service invoked too many times for one day: email.', 'limit-reached'],
    [
      'Service invoked too many times in a short time: email rateMax. Try Utilities.sleep(1000) between calls.',
      'temporary',
    ],
    ['Exception: Service invoked too many times in a short time: email', 'temporary'],
    ['Invalid email: ana@example', 'failed'],
    ['Exception: Invalid email: ana@example', 'failed'],
    ['Failed to send email: no recipient', 'failed'],
    ['Limit Exceeded: Email Body Size.', 'failed'],
    ['Limit exceeded: Email Total Attachments Size.', 'failed'],
    ['Limit exceeded: Email Attachments Per Message.', 'failed'],
  ])('EC-026, AC-5: "%s" is "%s"', (message, result) => {
    expect(resultFor(message)).toBe(result);
  });

  it.each([
    '',
    'Service error: Mail',
    'Server error occurred, please try again.',
    'Service unavailable: Mail',
    'Service timed out: Mail',
    'Gmail operation not allowed.',
    'Service using too much computer time for one day',
    // Limits of other services say nothing about the email.
    'Service invoked too many times for one day: urlfetch.',
    'Service invoked too many times in a short time: urlfetch',
    // More text around a known message can change what it means.
    'Sent, but: Service invoked too many times for one day: email.',
    'Service invoked too many times for one day: email. Sent anyway.',
    'Sent, but: Service invoked too many times in a short time: email',
    'Service invoked too many times in a short time: emails',
    'The address had a problem. Invalid email: ana@example',
    'Not certain.\nService invoked too many times for one day: email.',
    'Service invoked too many times for one day: email.\nSent anyway.',
    'Not certain.\nService invoked too many times in a short time: email',
    'Not certain.\nInvalid email: ana@example',
    // The patterns in Google's list, for another service.
    'Service invoked too many times: Calendar.',
    'Service invoked too many times in a short time: Calendar. Try Utilities.sleep(1000) between calls.',
    'Limit exceeded: Email Body Sizes',
    'Limit exceeded: Email Something New',
    // Google translates its messages.
    'Se ha invocado el servicio demasiadas veces en un solo día: email.',
  ])('EC-026, AC-5: "%s" is uncertain', (message) => {
    expect(resultFor(message)).toBe('uncertain');
  });

  it.each([undefined, null, 'Invalid email: ana@example', {}])(
    'EC-026: %s, which is no error, is uncertain',
    (thrown) => {
      expect(resultOf(readMailError(thrown))).toBe('uncertain');
    },
  );

  it('EC-026, AC-6: never repeats what Google wrote', () => {
    const messages = [
      'Service invoked too many times for one day: email.',
      'Service invoked too many times in a short time: email for ana@example.com',
      'Invalid email: ana@example.com',
      'Unknown problem with ana@example.com',
    ].map((message) => readMailError(new Error(message)).message);
    expect(messages).toEqual([
      'Gmail sends no more emails today.',
      'Gmail was asked too often.',
      'Gmail refused the email.',
      'It is not certain whether Gmail sent the email.',
    ]);
  });
});
