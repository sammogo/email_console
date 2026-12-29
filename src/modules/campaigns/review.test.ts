import { describe, expect, it, vi } from 'vitest';
import { fakeError } from '../../adapters/fakes/fake-error.ts';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import type { Customer } from '../contacts/customers.ts';
import { buildEmail, problemGroup, type EmailProblem } from '../sending/build-email.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { EMPTY_TEMPLATE, type TemplateContent } from '../templates/templates.ts';
import { EMPTY_DRAFT, type DraftContent } from './drafts.ts';
import type { Audience } from './recipients.ts';
import { checkReview, isReviewOld, loadReview, type Review } from './review.ts';

type Fakes = ReturnType<typeof fakeServices>;

const DETAILS = {
  name: 'Example Shop',
  address: '1 Main Street',
  email: 'shop@example.com',
  phone: '',
};
const NO_DETAILS = { name: '', address: '', email: '', phone: '' };
const CONTENT: TemplateContent = {
  ...EMPTY_TEMPLATE,
  name: 'Spring news',
  subject: 'Hello',
  text: 'Hi {{firstName}}',
};
const rose: TemplatePicture = {
  data: new Uint8Array([1, 2, 3]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: 'A rose',
  position: 'above',
};
const audience = (change: Partial<Audience>) => ({
  audience: { ...EMPTY_DRAFT.audience, ...change },
});

/** Saved as it is, although the editor would refuse some of these. */
const saveTemplate = (
  services: Fakes,
  change: Partial<TemplateContent> = {},
  pictures = [rose],
) => {
  const template = { ...CONTENT, ...change, id: 'spring', updatedAt: services.clock.now() };
  return services.templates.add(template, pictures);
};
const saveDraft = (services: Fakes, change: Partial<DraftContent> = {}) =>
  services.campaigns.addDraft({
    name: 'May sale',
    templateId: 'spring',
    ...audience({ everyone: true }),
    ...change,
    id: 'one',
    createdBy: 'owner@example.com',
    createdAt: services.clock.now(),
  });
const add = async (services: Fakes, id: string, change: Partial<Customer> = {}) => {
  const customer: Customer = {
    id,
    email: `${id}@example.com`,
    firstName: id,
    lastName: 'Example',
    linkCode: `code${id}`,
    createdAt: services.clock.now(),
    ...change,
  };
  await services.customers.add(customer);
  return customer;
};
/** A draft for everyone that can be sent to Ana and Bea. */
const setUp = async () => {
  const services = fakeServices();
  await services.business.save(DETAILS);
  services.senders.entries = [
    { id: 's', email: 'sender@example.com', lastRunAt: services.clock.now(), emailsLeft: 9 },
  ];
  services.senders.chosen = 's';
  await saveTemplate(services);
  const ana = await add(services, 'ana');
  const bea = await add(services, 'bea');
  await saveDraft(services);
  return { services, ana, bea };
};
const review = async (services: Fakes): Promise<Review> => (await loadReview(services, 'one'))!;
const check = async (services: Fakes) => checkReview(await review(services), services.clock.now());
const causes = async (services: Fakes) => (await check(services)).causes;

describe('EC-023: loading a review', () => {
  it('keeps everything that was read together, with the time', async () => {
    const { services, ana, bea } = await setUp();
    services.dailyLimit.saved = 2;
    services.campaigns.running = [{ total: 5, sent: 2, failed: 0, uncertain: 0, skipped: 0 }];
    services.suppressions.entries.set('bea', { bouncedAt: services.clock.now() });
    const loaded = await review(services);
    expect(loaded).toEqual({
      reviewedAt: services.clock.now(),
      draft: await services.campaigns.getDraft('one'),
      template: {
        template: { ...CONTENT, id: 'spring', updatedAt: services.clock.now() },
        pictures: [rose],
      },
      details: DETAILS,
      siteAddress: 'https://shop.example.com',
      workedOut: {
        recipients: [ana],
        skipped: [{ customer: bea, reason: 'bounced' }],
        missing: { groupIds: [], customerIds: [] },
      },
      sending: { status: 'ready', sender: services.senders.entries[0] },
      dailyLimit: 2,
      waitingFirst: 3,
      // The clock says January 5. The 3 waiting emails and this one take 2 days.
      finish: new Date(2026, 0, 6),
    });
  });

  it('reads each customer, template and picture once', async () => {
    const { services } = await setUp();
    await review(services);
    expect(services.customers.reads).toBe(2);
    expect([services.templates.reads, services.templates.pictureReads]).toEqual([1, 1]);
    expect([services.campaigns.reads, services.business.reads]).toEqual([1, 1]);
  });

  it('has the time from before the reading, not from after it', async () => {
    const { services } = await setUp();
    const start = services.clock.now();
    vi.spyOn(services.business, 'get').mockImplementation(() => {
      services.clock.advanceMinutes(3);
      return Promise.resolve(DETAILS);
    });
    expect((await review(services)).reviewedAt).toEqual(start);
  });

  it('gives nothing for a missing draft, and reads no customers', async () => {
    const { services } = await setUp();
    expect(await loadReview(services, 'other')).toBeUndefined();
    expect(services.customers.reads).toBe(0);
  });

  it('does not look up a template when none is chosen', async () => {
    const { services } = await setUp();
    await saveDraft(services, { templateId: '' });
    expect((await review(services)).template).toBeUndefined();
    expect(services.templates.reads).toBe(0);
  });

  it.each([
    'business',
    'campaigns',
    'customers',
    'dailyLimit',
    'groups',
    'senders',
    'suppressions',
    'templates',
  ] as const)('fails when %s cannot be read, and never looks empty', async (name) => {
    const { services } = await setUp();
    await saveDraft(services, audience({ everyone: true, excludedGroupIds: ['loyal'] }));
    services[name].offline = true;
    await expect(loadReview(services, 'one')).rejects.toThrow('No connection.');
  });

  it('reports that the free limit is used up before it reads anything else', async () => {
    const { services } = await setUp();
    const limit = fakeError('resource-exhausted');
    vi.spyOn(services.customers, 'count').mockRejectedValue(limit);
    await expect(loadReview(services, 'one')).rejects.toBe(limit);
    expect([services.campaigns.reads, services.customers.reads]).toEqual([0, 0]);
  });

  it('fails when the emails that wait first cannot be counted', async () => {
    const { services } = await setUp();
    vi.spyOn(services.campaigns, 'runningCounts').mockRejectedValue(fakeError('unavailable'));
    await expect(loadReview(services, 'one')).rejects.toThrow('Details from Firebase.');
  });
});

describe('EC-023 AC-3: what blocks sending', () => {
  it('allows a complete campaign', async () => {
    const { services } = await setUp();
    expect(await check(services)).toEqual({
      causes: [],
      partsToReplace: [],
      isOld: false,
      mayConfirm: true,
    });
  });

  it('lists every cause at once, also when the template was deleted', async () => {
    const { services } = await setUp();
    await services.business.save(NO_DETAILS);
    services.senders.chosen = undefined;
    services.siteAddress = 'http://192.0.2.1';
    const groups = {
      groupIds: ['gone1', 'gone2', 'both'],
      excludedGroupIds: ['both'],
    };
    await saveDraft(services, { name: '', templateId: 'deleted', ...audience(groups) });
    const result = await check(services);
    expect(result).toEqual({
      causes: [
        { kind: 'no-name' },
        { kind: 'template-deleted' },
        { kind: 'excluded-group-deleted', count: 1 },
        { kind: 'chosen-group-deleted', count: 3 },
        { kind: 'no-recipients' },
        {
          kind: 'sending-account',
          check: expect.objectContaining({ status: 'none-chosen' }) as unknown,
        },
        {
          kind: 'email-problem',
          problem: { kind: 'incomplete-details', missing: ['name', 'address', 'contact'] },
          customer: undefined,
        },
        {
          kind: 'email-problem',
          problem: { kind: 'invalid-site-address' },
          customer: undefined,
        },
      ],
      partsToReplace: [],
      isOld: false,
      mayConfirm: false,
    });
  });

  it('blocks incomplete business details', async () => {
    const { services, ana } = await setUp();
    await services.business.save({ ...DETAILS, address: ' ' });
    const problem = { kind: 'incomplete-details', missing: ['address'] };
    expect(await causes(services)).toEqual([{ kind: 'email-problem', problem, customer: ana }]);
    expect((await check(services)).mayConfirm).toBe(false);
  });

  it('blocks a chosen account that is not connected', async () => {
    const { services } = await setUp();
    services.senders.chosen = 'other';
    const { sending } = await review(services);
    expect(sending.status).toBe('not-connected');
    expect(await causes(services)).toEqual([{ kind: 'sending-account', check: sending }]);
  });

  it('does not block an account that is not responding', async () => {
    const { services } = await setUp();
    services.clock.advanceMinutes(61);
    expect((await review(services)).sending.status).toBe('not-responding');
    expect(await check(services)).toMatchObject({ causes: [], mayConfirm: true });
  });

  it('blocks when no template is chosen', async () => {
    const { services } = await setUp();
    await saveDraft(services, { templateId: '' });
    expect(await causes(services)).toEqual([{ kind: 'no-template' }]);
  });

  it('blocks when every chosen customer is skipped', async () => {
    const { services } = await setUp();
    for (const id of ['ana', 'bea']) services.suppressions.entries.set(id, 'damaged');
    const loaded = await review(services);
    expect(loaded.workedOut.skipped.map(({ reason }) => reason)).toEqual([
      'damaged-entry',
      'damaged-entry',
    ]);
    expect(loaded.finish).toBeUndefined();
    expect(await causes(services)).toEqual([{ kind: 'no-recipients' }]);
  });

  it('blocks a deleted group that was left out, although there are recipients', async () => {
    const { services } = await setUp();
    await saveDraft(services, audience({ everyone: true, excludedGroupIds: ['gone'] }));
    expect(await causes(services)).toEqual([{ kind: 'excluded-group-deleted', count: 1 }]);
  });

  it('blocks a deleted group that was chosen, although there are recipients', async () => {
    const { services } = await setUp();
    await services.groups.add({ id: 'loyal', name: 'Loyal' });
    await add(services, 'cleo', { groupIds: ['loyal'] });
    await saveDraft(services, audience({ groupIds: ['gone', 'loyal'] }));
    expect(await causes(services)).toEqual([{ kind: 'chosen-group-deleted', count: 1 }]);
  });

  it('does not block when a selected customer was deleted', async () => {
    const { services } = await setUp();
    const people = { customerIds: ['ana', 'gone'], linkCodes: ['codeana', 'codegone'] };
    await saveDraft(services, audience(people));
    expect((await review(services)).workedOut.missing.customerIds).toEqual(['gone']);
    expect((await check(services)).mayConfirm).toBe(true);
  });

  it('lists each problem of the template once, together with those of its pictures', async () => {
    const { services, ana } = await setUp();
    await saveTemplate(services, { subject: '', text: 'Hi {{nick}}', buttonUrl: 'example.com' }, [
      { ...rose, alt: '' },
      { ...rose, data: new Uint8Array() },
    ]);
    expect(await causes(services)).toEqual([
      { kind: 'template-problem', problem: { kind: 'empty', place: 'subject' } },
      {
        kind: 'template-problem',
        problem: { kind: 'unknown', text: '{{nick}}', place: 'text' },
      },
      { kind: 'template-problem', problem: { kind: 'no-button-label' } },
      { kind: 'template-problem', problem: { kind: 'invalid-address' } },
      {
        kind: 'email-problem',
        problem: { kind: 'no-description', picture: 1 },
        customer: ana,
      },
      {
        kind: 'email-problem',
        problem: { kind: 'missing-picture', picture: 2 },
        customer: ana,
      },
    ]);
  });

  it('lists a button without an address once', async () => {
    const { services } = await setUp();
    await saveTemplate(services, { buttonLabel: 'Shop' });
    expect(await causes(services)).toEqual([
      { kind: 'template-problem', problem: { kind: 'no-button-address' } },
    ]);
  });

  it('still finds the problems of the template without recipients', async () => {
    const { services } = await setUp();
    await saveTemplate(services, { heading: '{{nick}}' }, [{ ...rose, alt: '' }]);
    await saveDraft(services, audience({}));
    expect(await causes(services)).toEqual([
      { kind: 'no-recipients' },
      {
        kind: 'template-problem',
        problem: { kind: 'unknown', text: '{{nick}}', place: 'heading' },
      },
      {
        kind: 'email-problem',
        problem: { kind: 'no-description', picture: 1 },
        customer: undefined,
      },
    ]);
  });

  const emptySubject = { kind: 'empty', place: 'subject' };
  const NO_WORDS = { firstName: '', lastName: '', fullName: '' };

  it.each<[string, string, Partial<Customer>]>([
    ['first name', '{{firstName}}', { firstName: ' ' }],
    ['invisible first name', '{{firstName}}', { firstName: '\u0001' }],
    ['last name', '{{lastName}}', { lastName: '' }],
    ['neutral greeting', '{{fullName}}', { neutralGreeting: true }],
  ])('finds a recipient whose subject is empty because of her %s', async (_name, subject, who) => {
    const { services } = await setUp();
    await saveTemplate(services, { subject, fallbacks: NO_WORDS });
    expect(await causes(services)).toEqual([]);
    const cleo = await add(services, 'cleo', who);
    await add(services, 'dora', who);
    expect(await causes(services)).toEqual([
      { kind: 'email-problem', problem: emptySubject, customer: cleo },
    ]);
  });

  it('does not mix up a neutral greeting with a customer who has only one name', async () => {
    const { services } = await setUp();
    await add(services, 'dora', { lastName: '' });
    await add(services, 'eva', { firstName: '' });
    await saveTemplate(services, { subject: '{{fullName}}', fallbacks: NO_WORDS });
    expect(await causes(services)).toEqual([]);
    const fay = await add(services, 'fay', { neutralGreeting: true });
    expect(await causes(services)).toEqual([
      { kind: 'email-problem', problem: emptySubject, customer: fay },
    ]);
  });

  it('tells apart two customers who differ only in the full name', async () => {
    const { services } = await setUp();
    const fallbacks = { ...NO_WORDS, firstName: 'there' };
    await saveTemplate(services, { subject: '{{fullName}}', fallbacks });
    await saveDraft(
      services,
      audience({ customerIds: ['cleo', 'dora'], linkCodes: ['codecleo', 'codedora'] }),
    );
    // Neither has an empty first name, because of the fallback, and both have no last name.
    await add(services, 'cleo', { lastName: '' });
    const dora = await add(services, 'dora', { neutralGreeting: true });
    expect(await causes(services)).toEqual([
      { kind: 'email-problem', problem: emptySubject, customer: dora },
    ]);
  });

  it('lists a button that only the email refuses, next to another problem of the template', async () => {
    const { services, ana } = await setUp();
    // The template check does not see the invisible character, but the email cannot use it.
    const buttonUrl = 'https://example.com/\u0001sale';
    await saveTemplate(services, { subject: '', buttonLabel: 'Shop', buttonUrl });
    expect(await causes(services)).toEqual([
      { kind: 'template-problem', problem: emptySubject },
      { kind: 'email-problem', problem: { kind: 'invalid-button-address' }, customer: ana },
    ]);
  });

  it.each<[string, Partial<Audience>, number]>([
    ['nobody is chosen', {}, 0],
    ['the only selected customer is gone', { customerIds: ['gone'], linkCodes: ['codegone'] }, 1],
  ])('blocks when %s, and has no finish date', async (_name, chosen, missing) => {
    const { services } = await setUp();
    await saveDraft(services, audience(chosen));
    const loaded = await review(services);
    expect(loaded.workedOut.missing.customerIds).toHaveLength(missing);
    expect(loaded.finish).toBeUndefined();
    expect(checkReview(loaded, services.clock.now())).toMatchObject({
      causes: [{ kind: 'no-recipients' }],
      mayConfirm: false,
    });
  });

  it('finds a recipient whose unsubscribe link is damaged', async () => {
    const { services } = await setUp();
    const cleo = await add(services, 'cleo', { linkCode: 'not a code' });
    expect(await causes(services)).toEqual([
      { kind: 'email-problem', problem: { kind: 'invalid-link-code' }, customer: cleo },
    ]);
  });
});

describe('EC-023 AC-3: the review and the emails agree', () => {
  const NAMES = ['Ana', '', ' ', '\u0001', '\n\u007f', '\u2028', '\ufeff', '\u200b', '$&'];
  const NO_WORDS = { firstName: '', lastName: '', fullName: '' };
  /** Every combination of names, greetings, link codes and addresses, also impossible ones. */
  const varied = [...NAMES, '{{lastName}}'].flatMap((firstName) =>
    [...NAMES, '{{firstName}}'].flatMap((lastName) =>
      [false, true].flatMap((isNeutral) =>
        ['code1', '', 'not a code', 'code\n'].flatMap((linkCode) =>
          ['ana@example.com', ' ANA@example.com ', 'ana@example'].map((email, index): Customer => ({
            id: `${index}`,
            email,
            firstName,
            lastName,
            linkCode,
            createdAt: new Date(0),
            ...(isNeutral && { neutralGreeting: true }),
          })),
        ),
      ),
    ),
  );
  const sound = varied.filter(
    ({ email, linkCode }) => email === 'ana@example.com' && linkCode === 'code1',
  );

  it.each<[string, Partial<TemplateContent>, Customer[], string[]]>([
    ['first name', { subject: '{{firstName}}', fallbacks: NO_WORDS }, sound, ['empty subject']],
    ['last name', { text: '{{lastName}}', fallbacks: NO_WORDS }, sound, ['empty text']],
    [
      'full name',
      { subject: '{{fullName}}', text: '{{firstName}} {{lastName}}', fallbacks: NO_WORDS },
      sound,
      ['empty subject', 'empty text'],
    ],
    [
      'invisible fallback',
      { subject: '{{lastName}}', fallbacks: { ...NO_WORDS, lastName: '\u0001' } },
      sound,
      ['empty subject'],
    ],
    [
      'full name with a fallback for the first name',
      { subject: '{{fullName}}', fallbacks: { ...NO_WORDS, firstName: 'there' } },
      sound,
      ['empty subject'],
    ],
    ['fallback', { subject: '{{firstName}}' }, sound, []],
    ['damaged record', {}, varied, ['invalid-link-code', 'invalid-recipient']],
  ])('for every recipient: %s', async (_name, change, recipients, expected) => {
    const { services } = await setUp();
    await saveTemplate(services, change);
    const loaded = await review(services);
    loaded.workedOut.recipients = recipients;
    const nameOf = (problem: EmailProblem) =>
      problem.kind === 'empty' ? `empty ${problem.place}` : problem.kind;

    const refused = new Set<string>();
    /** The different answers of buildEmail() in each group, of which there must be only one. */
    const answers = new Map<string, Set<string>>();
    for (const customer of recipients) {
      const { details, siteAddress } = loaded;
      const result = buildEmail({ ...loaded.template!, customer, details, siteAddress });
      const problems = result.status === 'refused' ? result.problems : [];
      problems.forEach((one) => refused.add(nameOf(one)));
      const group = problemGroup(customer, loaded.template!.template.fallbacks);
      answers.set(group, (answers.get(group) ?? new Set()).add(JSON.stringify(problems)));
    }
    expect([...answers.values()].filter(({ size }) => size > 1)).toEqual([]);
    // Only a few emails are made, however many recipients there are.
    expect(answers.size).toBeLessThanOrEqual(20);
    const found = checkReview(loaded, services.clock.now()).causes.map((cause) =>
      cause.kind === 'email-problem' ? nameOf(cause.problem) : cause.kind,
    );
    expect([...refused].sort()).toEqual(expected);
    expect(found.sort()).toEqual(expected);
  });
});

describe('EC-023 AC-5: the age of a review', () => {
  const at = (time: string) => new Date(`2026-01-05T${time}Z`);

  it.each([
    ['at once', '09:00:00.000', false],
    ['after exactly 15 minutes', '09:15:00.000', false],
    ['a moment later', '09:15:00.001', true],
    ['when the clock was set back', '08:59:59.999', true],
  ])('%s', (_name, now, expected) => {
    expect(isReviewOld({ reviewedAt: at('09:00:00.000') }, at(now))).toBe(expected);
  });

  it('must be refreshed before confirming, and then it may be confirmed again', async () => {
    const { services } = await setUp();
    const loaded = await review(services);
    services.clock.advanceMinutes(15);
    expect(checkReview(loaded, services.clock.now())).toMatchObject({
      isOld: false,
      mayConfirm: true,
    });
    services.clock.advanceMinutes(1);
    expect(checkReview(loaded, services.clock.now())).toEqual({
      causes: [],
      partsToReplace: [],
      isOld: true,
      mayConfirm: false,
    });
    expect((await check(services)).mayConfirm).toBe(true);
  });
});

describe('EC-023 AC-6: parts to replace', () => {
  it('names them, also in the description of a picture, without blocking', async () => {
    const { services } = await setUp();
    await saveTemplate(services, { subject: 'New: [product name]' }, [
      { ...rose, alt: '[what it shows]' },
    ]);
    expect(await check(services)).toEqual({
      causes: [],
      partsToReplace: ['[product name]', '[what it shows]'],
      isOld: false,
      mayConfirm: true,
    });
  });
});
