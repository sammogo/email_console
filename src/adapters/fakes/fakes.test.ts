import { describe, expect, it } from 'vitest';
import { DailyLimitError, TemporarySendError } from '../../modules/sending/email-sender.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeGmail } from './fake-gmail.ts';

const email = {
  to: 'ana@example.com',
  senderName: 'Example Shop',
  subject: 'Hello',
  html: '<p>Hi Ana</p>',
  text: 'Hi Ana',
};

describe('FakeClock', () => {
  it('moves only when told to', () => {
    const clock = new FakeClock();
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:00.000Z');
    clock.advanceMinutes(90);
    expect(clock.now().toISOString()).toBe('2026-01-05T10:30:00.000Z');
  });
});

describe('FakeGmail', () => {
  it('records a complete email as it is', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock);
    gmail.send(email);
    expect(gmail.sent).toEqual([{ ...email, at: clock.now() }]);
  });

  it('EC-041: records the pictures of an email', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock);
    const picture = {
      name: 'picture1',
      type: 'image/jpeg' as const,
      data: new Uint8Array([1, 2]),
    };
    gmail.send({ ...email, pictures: [picture] });
    expect(gmail.sent).toEqual([{ ...email, pictures: [picture], at: clock.now() }]);
  });

  it('records empty texts for a missing sender name and plain text', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock);
    const short = { to: 'ana@example.com', subject: 'Hello', html: '<p>Hi Ana</p>' };
    gmail.send(short);
    expect(gmail.sent).toEqual([{ ...short, senderName: '', text: '', at: clock.now() }]);
  });

  it('stops at the daily limit until 24 hours have passed', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock, 2);
    gmail.send(email);
    gmail.send(email);
    clock.advanceMinutes(24 * 60 - 1);
    expect(() => gmail.send(email)).toThrow(DailyLimitError);
    clock.advanceMinutes(1);
    gmail.send(email);
    expect(gmail.sent).toHaveLength(3);
  });

  it('fails once without sending', () => {
    const gmail = new FakeGmail(new FakeClock());
    gmail.failOnce();
    expect(() => gmail.send(email)).toThrow(TemporarySendError);
    expect(gmail.sent).toHaveLength(0);
    gmail.send(email);
    expect(gmail.sent).toHaveLength(1);
  });

  it('can crash after the email was sent', () => {
    const gmail = new FakeGmail(new FakeClock());
    gmail.crashAfterNextSend();
    expect(() => gmail.send(email)).toThrow('The program stopped after sending.');
    expect(gmail.sent).toHaveLength(1);
  });
});
