import { describe, expect, it } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { requestTest, type TestRequest } from './test-email.ts';

const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const { name: _name, ...EMPTY } = EMPTY_TEMPLATE;
const TEMPLATE = { ...EMPTY, subject: 'News for {{firstName}}', text: 'Hi {{firstName}}' };
const ANA_ID = 'a'.repeat(64);
const CODE = 'c0de'.repeat(8);
/** As the preview has her, with a link code that must not be saved. */
const ANA = {
  ...{ id: ANA_ID, email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez' },
  ...{ linkCode: CODE, createdAt: new Date(0) },
};
const rose: TemplatePicture = {
  ...{ data: new Uint8Array([1, 2, 255]), type: 'image/jpeg', width: 10, height: 20 },
  ...{ alt: 'A rose', position: 'above' },
};
const REQUEST: TestRequest = {
  ...{ account: 'owner@example.com', template: TEMPLATE, pictures: [rose], customer: ANA },
};
const REFUSED = { status: 'refused', templateProblems: [], emailProblems: [] };

/** Complete details, and a chosen account that responds. */
const setUp = async () => {
  const services = fakeServices();
  await services.business.save(DETAILS);
  const lastRunAt = services.clock.now();
  services.senders.entries = [{ id: 's', email: 'sender@example.com', lastRunAt, emailsLeft: 9 }];
  services.senders.chosen = 's';
  return services;
};
type Fakes = Awaited<ReturnType<typeof setUp>>;
const ask = (services: Fakes, change: Partial<TestRequest> = {}) =>
  requestTest(services, { ...REQUEST, ...change });
const idOf = async (services: Fakes, change: Partial<TestRequest> = {}) => {
  const result = await ask(services, change);
  return result.status === 'requested' ? result.id : result.status;
};

describe('EC-030: asking for a test', () => {
  it('AC-3, AC-4: saves the content for her own address, without the code of the customer', async () => {
    const services = await setUp();
    const result = await ask(services, { account: ' Owner@Example.com' });
    expect(result).toEqual({
      status: 'requested',
      id: expect.stringMatching(/^[0-9a-f]{64}-1$/) as string,
      sending: { status: 'ready', sender: services.senders.entries[0] },
    });
    expect(services.testEmails.saved).toEqual([
      {
        id: result.status === 'requested' && result.id,
        data: {
          ...{ to: 'owner@example.com', template: TEMPLATE, details: DETAILS },
          ...{ customerId: ANA_ID, firstName: 'Ana', lastName: 'Lopez' },
          ...{ pictureCount: 1, status: 'waiting', attempts: 0, needsJob: true },
        },
        pictures: [rose],
      },
    ]);
    expect(JSON.stringify(services.testEmails.saved)).not.toContain(CODE);
  });

  it('saves the neutral greeting, and no ID for the made-up customer', async () => {
    const services = await setUp();
    const customer = { firstName: 'Ana', lastName: 'Example', neutralGreeting: true as const };
    await ask(services, { customer, pictures: [] });
    expect(services.testEmails.saved[0]).toMatchObject({
      data: { customerId: '', neutralGreeting: true, pictureCount: 0 },
      pictures: [],
    });
  });

  it('cleans the texts as saving a template does', async () => {
    const services = await setUp();
    const template = { ...TEMPLATE, subject: `  ${TEMPLATE.subject} ` };
    await ask(services, { template, pictures: [{ ...rose, alt: ' A\nrose ' }] });
    expect(services.testEmails.saved[0]).toMatchObject({
      data: { template: TEMPLATE },
      pictures: [{ alt: 'A rose' }],
    });
    // So this is the same test.
    await ask(services);
    expect(services.testEmails.saved).toHaveLength(1);
  });

  it('has only one waiting test for the same content, also after two presses at once', async () => {
    const services = await setUp();
    const [first, second] = await Promise.all([idOf(services), idOf(services)]);
    expect(second).toBe(first);
    services.testEmails.change(first, { status: 'sending' });
    expect(await idOf(services)).toBe(first);
    expect(services.testEmails.saved).toHaveLength(1);
    services.testEmails.change(first, { status: 'sent' });
    expect(await idOf(services)).toBe(first.replace(/1$/, '2'));
    expect(services.testEmails.saved).toHaveLength(2);
  });

  it('makes another test when anything in the email is different', async () => {
    const services = await setUp();
    const changes: Partial<TestRequest>[] = [
      {},
      { account: 'other@example.com' },
      { template: { ...TEMPLATE, heading: 'New' } },
      { customer: { ...ANA, firstName: 'Bea' } },
      { customer: { ...ANA, neutralGreeting: true } },
      { pictures: [] },
      { pictures: [{ ...rose, data: new Uint8Array([1, 2, 254]) }] },
      { pictures: [{ ...rose, alt: 'A tulip' }] },
      { pictures: [{ ...rose, position: 'below' }] },
    ];
    const ids = new Set<string>();
    for (const change of changes) ids.add(await idOf(services, change));
    await services.business.save({ ...DETAILS, phone: '555-0100' });
    ids.add(await idOf(services));
    expect(ids.size).toBe(changes.length + 1);
    expect([...ids].every((id) => id.endsWith('-1'))).toBe(true);
  });

  it('is saved while the chosen account does not respond, and says so', async () => {
    const services = await setUp();
    services.clock.advanceMinutes(61);
    expect(await ask(services)).toMatchObject({
      status: 'requested',
      sending: { status: 'not-responding' },
    });
    expect(services.testEmails.saved).toHaveLength(1);
  });

  it('passes on a lost connection', async () => {
    const services = await setUp();
    services.testEmails.offline = true;
    await expect(ask(services)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('EC-030 AC-7: refusing', () => {
  it('names the missing business details', async () => {
    const services = await setUp();
    await services.business.save({ name: 'Shop', address: '', email: '', phone: '' });
    expect(await ask(services)).toEqual({
      ...REFUSED,
      emailProblems: [{ kind: 'incomplete-details', missing: ['address', 'contact'] }],
      sending: { status: 'ready', sender: services.senders.entries[0] },
    });
    expect(services.testEmails.saved).toEqual([]);
  });

  it.each([
    [undefined, 'none-chosen', 'No sending account is chosen, so nothing can be sent.'],
    [
      'gone',
      'not-connected',
      'The chosen sending account is not connected, so nothing can be sent.',
    ],
  ])('names the sending account (chosen: %s)', async (chosen, status, reason) => {
    const services = await setUp();
    services.senders.chosen = chosen;
    const nextStep = expect.any(String) as string;
    expect(await ask(services)).toEqual({ ...REFUSED, sending: { status, reason, nextStep } });
    expect(services.testEmails.saved).toEqual([]);
  });

  it('names every cause, and none of them twice', async () => {
    const services = await setUp();
    await services.business.save({ ...DETAILS, address: '' });
    services.senders.chosen = undefined;
    const template = { ...TEMPLATE, subject: '', buttonLabel: 'Shop', buttonUrl: 'ftp://x' };
    expect(await ask(services, { template, pictures: [{ ...rose, alt: '' }] })).toMatchObject({
      status: 'refused',
      templateProblems: [{ kind: 'empty', place: 'subject' }, { kind: 'invalid-address' }],
      emailProblems: [
        { kind: 'incomplete-details', missing: ['address'] },
        { kind: 'no-description', picture: 1 },
      ],
      sending: { status: 'none-chosen' },
    });
  });

  it('refuses a template that could not be saved', async () => {
    const services = await setUp();
    const template = { ...TEMPLATE, text: 'Hi {{name}}' };
    expect(await ask(services, { template })).toMatchObject({
      templateProblems: [{ kind: 'unknown', place: 'text', text: '{{name}}' }],
      emailProblems: [],
    });
    expect(services.testEmails.saved).toEqual([]);
  });

  it('still names an empty text that only the finished email shows', async () => {
    const services = await setUp();
    const fallbacks = { firstName: '', lastName: '', fullName: '' };
    const template = { ...TEMPLATE, text: '{{lastName}}', fallbacks };
    expect(await ask(services, { template, customer: { ...ANA, lastName: '' } })).toMatchObject({
      status: 'refused',
      templateProblems: [],
      emailProblems: [{ kind: 'empty', place: 'text' }],
    });
  });
});
