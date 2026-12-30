import { describe, expect, it, vi } from 'vitest';
import { fakeError } from '../../adapters/fakes/fake-error.ts';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import type { Customer } from '../contacts/customers.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { EMPTY_TEMPLATE, type TemplateContent } from '../templates/templates.ts';
import { loadCampaign, loadCampaigns } from './campaigns.ts';
import {
  confirmCampaign,
  deleteDraft,
  openReview,
  RECIPIENTS_PER_STEP,
  type ConfirmResult,
} from './confirm.ts';
import { EMPTY_DRAFT, type DraftContent } from './drafts.ts';
import type { Review } from './review.ts';

type Fakes = ReturnType<typeof fakeServices>;

const DETAILS = {
  name: 'Example Shop',
  address: '1 Main Street',
  email: 'shop@example.com',
  phone: '',
};
const CONTENT: TemplateContent = {
  ...EMPTY_TEMPLATE,
  name: 'Spring news',
  subject: 'Hello {{firstName}}',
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
const everyone = { ...EMPTY_DRAFT.audience, everyone: true };
const counts = (total: number) => ({ total, sent: 0, failed: 0, uncertain: 0, skipped: 0 });

const saveTemplate = (
  services: Fakes,
  change: Partial<TemplateContent> = {},
  pictures = [rose],
) => {
  const template = { ...CONTENT, ...change, id: 'spring', updatedAt: services.clock.now() };
  return services.templates.add(template, pictures);
};
const saveDraft = (services: Fakes, change: Partial<DraftContent> = {}, id = 'one') =>
  services.campaigns.addDraft({
    name: 'May sale',
    templateId: 'spring',
    audience: everyone,
    ...change,
    id,
    createdBy: 'owner@example.com',
    createdAt: services.clock.now(),
  });
const customer = (id: string, change: Partial<Customer> = {}): Customer => ({
  id,
  email: `${id}@example.com`,
  firstName: id,
  lastName: 'Example',
  linkCode: `code${id}`,
  createdAt: new Date('2026-01-05T09:00:00.000Z'),
  ...change,
});
const edit = (services: Fakes, id: string, firstName: string) =>
  services.customers.edit(customer(id), { ...customer(id), firstName });
/** A draft for everyone that can be sent. */
const setUp = async (...people: Customer[]) => {
  const services = fakeServices();
  await services.business.save(DETAILS);
  services.senders.entries = ['s', 't'].map((id) => ({
    id,
    email: `${id}@example.com`,
    lastRunAt: services.clock.now(),
    emailsLeft: 9,
  }));
  services.senders.chosen = 's';
  await saveTemplate(services);
  for (const one of people) await services.customers.add(one);
  await saveDraft(services);
  return services;
};
const three = () =>
  setUp(customer('ana'), customer('bea', { neutralGreeting: true }), customer('cleo'));
const many = (count: number) =>
  setUp(...Array.from({ length: count }, (_, index) => customer(`c${10_000 + index}`)));

const reviewOf = async (services: Fakes): Promise<Review> => {
  const { review } = await openReview(services, 'one');
  return review!;
};
const confirm = (services: Fakes, review: Review) =>
  confirmCampaign(services, review, 'Owner@Example.com');
const statusOf = async ({ campaigns }: Fakes) => (await campaigns.getCampaign('one'))?.status;
const savedIds = ({ campaigns }: Fakes) => campaigns.recipients('one').map(({ id }) => id);
const idsOf = (review: Review) => review.workedOut.recipients.map(({ id }) => id).sort();

/**
 * Loses the connection after this many steps of an attempt, and returns the result. The connection
 * is back when the status is read, unless `canRead` is false.
 */
const stopAfter = async (services: Fakes, review: Review, saves: number, canRead = true) => {
  const { campaigns } = services;
  const start = campaigns.startAttempt.bind(campaigns);
  const get = campaigns.getCampaign.bind(campaigns);
  vi.spyOn(campaigns, 'startAttempt').mockImplementationOnce((...values) => {
    campaigns.stepsLeft = saves;
    vi.spyOn(campaigns, 'getCampaign').mockImplementationOnce((id) => {
      if (canRead) campaigns.stepsLeft = Infinity;
      return get(id);
    });
    return start(...values);
  });
  const result = await confirm(services, review);
  campaigns.stepsLeft = Infinity;
  return result;
};

describe('EC-024 AC-1: confirming', () => {
  it('saves the email, the details, the counts and one entry for each customer', async () => {
    const services = await three();
    services.suppressions.entries.set('cleo', { bouncedAt: services.clock.now() });
    expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
    expect(services.campaigns.frozen('one')).toEqual({
      template: { ...CONTENT, updatedAt: services.clock.now() },
      details: DETAILS,
      counts: counts(2),
      // EC-027: the job must not send the email without its picture.
      pictureCount: 1,
      confirmedBy: 'owner@example.com',
      confirmedAt: services.clock.now(),
    });
    const [ana, bea, ...others] = services.campaigns.recipients('one');
    const waiting = {
      lastName: 'Example',
      status: 'waiting',
      attempts: 0,
      attemptId: '01'.repeat(16),
    };
    expect(ana).toStrictEqual({
      id: 'ana',
      email: 'ana@example.com',
      firstName: 'ana',
      linkCode: 'codeana',
      ...waiting,
    });
    expect(bea).toStrictEqual({
      id: 'bea',
      email: 'bea@example.com',
      firstName: 'bea',
      linkCode: 'codebea',
      neutralGreeting: true,
      ...waiting,
    });
    expect(others).toEqual([]);
    expect(await services.campaigns.runningCounts()).toEqual([counts(2)]);
  });

  it('is no longer a draft', async () => {
    const services = await three();
    await confirm(services, await reviewOf(services));
    const { template, details } = services.campaigns.frozen('one')!;
    expect(await loadCampaign(services.campaigns, 'one')).toEqual({
      id: 'one',
      name: 'May sale',
      createdAt: services.clock.now(),
      status: 'running',
      attemptId: '01'.repeat(16),
      counts: counts(3),
      subject: 'Hello {{firstName}}',
      confirmedBy: 'owner@example.com',
      confirmedAt: services.clock.now(),
      // EC-033
      email: { template, details, pictureCount: 1 },
    });
    expect(await services.campaigns.listDrafts()).toEqual([]);
    expect(await services.campaigns.replaceDraft('one', EMPTY_DRAFT)).toBe(false);
  });
});

it('EC-024 AC-2: later changes elsewhere do not change the saved email and list', async () => {
  const services = await three();
  await services.groups.add({ id: 'loyal', name: 'Loyal' });
  const review = await reviewOf(services);
  await confirm(services, review);
  const before = structuredClone([
    services.campaigns.frozen('one'),
    services.campaigns.recipients('one'),
  ]);
  await saveTemplate(services, { subject: 'Other', text: 'Other' }, []);
  await services.templates.remove('spring');
  await services.business.save({ ...DETAILS, name: 'Other Shop' });
  await services.groups.remove('loyal');
  await edit(services, 'ana', 'Other');
  await services.customers.remove(customer('cleo'));
  // Not even through the objects that were saved.
  review.details.name = 'Other';
  review.template!.template.fallbacks.firstName = 'Other';
  review.workedOut.recipients[0]!.firstName = 'Other';
  expect([services.campaigns.frozen('one'), services.campaigns.recipients('one')]).toEqual(before);
});

describe('EC-024 AC-3: a stop halfway', () => {
  it('saves 1,400 recipients in groups of at most 500 writes', async () => {
    const services = await many(1400);
    const change = vi.spyOn(services.campaigns, 'changeRecipients');
    expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
    expect(change.mock.calls.map(([, , { save }]) => save.length)).toEqual([400, 400, 400, 200]);
    expect(RECIPIENTS_PER_STEP).toBeLessThan(500);
    expect(savedIds(services)).toHaveLength(1400);
  });

  it('gives the cloud job nothing, and is a draft again when the owner returns', async () => {
    const services = await many(1400);
    // The start, reading the leftovers, and two of the four groups.
    const result = await stopAfter(services, await reviewOf(services), 4);
    const { problem } = services.campaigns;
    expect(result).toEqual({ status: 'stopped', at: 'preparing', error: problem });
    expect(savedIds(services)).toHaveLength(800);
    expect(await services.campaigns.runningCounts()).toEqual([]);

    services.clock.advanceMinutes(4.9);
    expect(await loadCampaigns(services.campaigns)).toMatchObject([{ status: 'preparing' }]);
    services.clock.advanceMinutes(0.1);
    expect(await loadCampaigns(services.campaigns)).toEqual([
      { id: 'one', name: 'May sale', createdAt: expect.any(Date) as Date, status: 'draft' },
    ]);
    expect(await services.campaigns.listDrafts()).toHaveLength(1);
    expect(await services.campaigns.runningCounts()).toEqual([]);
  });

  it('counts the 5 minutes from the last progress', async () => {
    const services = await many(500);
    const { campaigns, clock } = services;
    const change = campaigns.changeRecipients.bind(campaigns);
    vi.spyOn(campaigns, 'changeRecipients').mockImplementation((...values) => {
      clock.advanceMinutes(4);
      return change(...values);
    });
    await stopAfter(services, await reviewOf(services), 3);
    clock.advanceMinutes(0.9);
    expect(await loadCampaign(campaigns, 'one')).toMatchObject({ status: 'preparing' });
    clock.advanceMinutes(4);
    expect(await loadCampaign(campaigns, 'one')).toMatchObject({ status: 'draft' });
  });

  // The steps are the start, the leftovers, three groups, the pictures, and the last step.
  const preparing = Array<string>(5).fill('stopped preparing');
  const unknown = Array<string>(7).fill('uncertain');
  it.each([
    ['saved nothing', true, ['stopped draft', ...preparing, 'stopped last-step']],
    ['lost its answer', true, ['stopped preparing', ...preparing, 'confirmed']],
    ['saved nothing', false, unknown],
    ['lost its answer', false, unknown],
  ])(
    'is never half confirmed after a step that %s, and can be confirmed again (status can be read: %s)',
    async (how, canRead, expected) => {
      const results: string[] = [];
      for (let saves = 0; saves < 7; saves++) {
        const services = await many(900);
        const review = await reviewOf(services);
        services.campaigns.losesAnswer = how === 'lost its answer';
        const result = await stopAfter(services, review, saves, canRead);
        results.push(result.status === 'stopped' ? `stopped ${result.at}` : result.status);
        if ('error' in result) expect(result.error).toBe(services.campaigns.problem);
        const running = await services.campaigns.runningCounts();
        if ((await statusOf(services)) === 'running') {
          expect([running, savedIds(services)]).toEqual([[counts(900)], idsOf(review)]);
          continue;
        }
        expect(running).toEqual([]);
        services.clock.advanceMinutes(5);
        const again = await reviewOf(services);
        expect(await confirm(services, again)).toEqual({ status: 'confirmed' });
        expect(savedIds(services)).toEqual(idsOf(again));
      }
      expect(results).toEqual(expected);
    },
  );
});

describe('EC-044: the pictures of a campaign', () => {
  const tulip: TemplatePicture = {
    ...rose,
    data: new Uint8Array([9, 8]),
    alt: 'A tulip',
    position: 'below',
  };
  const lily: TemplatePicture = { ...rose, data: new Uint8Array([7]), alt: 'A lily' };
  const saved = ({ campaigns }: Fakes) => campaigns.pictures('one');
  const countOf = ({ campaigns }: Fakes) => campaigns.frozen('one')?.pictureCount;
  /** The start, the leftovers and the only group of recipients come before the pictures. */
  const BEFORE_PICTURES = 3;

  it('AC-1: stay the same when those of the template change or it is deleted', async () => {
    const services = await three();
    await saveTemplate(services, {}, [rose, tulip]);
    const review = await reviewOf(services);
    expect(await confirm(services, review)).toEqual({ status: 'confirmed' });
    const before = structuredClone([rose, tulip]);
    expect([saved(services), countOf(services)]).toEqual([before, 2]);
    await saveTemplate(services, {}, [lily]);
    expect(saved(services)).toEqual(before);
    await services.templates.remove('spring');
    // Not even through the object that was saved.
    review.template!.pictures.pop();
    expect(saved(services)).toEqual(before);
  });

  it.each([
    ['saved nothing', []],
    ['lost its answer', [rose, tulip, lily]],
  ])(
    'AC-2: nothing is sent after a step that %s, and the next review replaces them',
    async (how, left) => {
      for (const next of [[lily, rose], [tulip], []]) {
        const services = await three();
        await saveTemplate(services, {}, [rose, tulip, lily]);
        services.campaigns.losesAnswer = how === 'lost its answer';
        const result = await stopAfter(services, await reviewOf(services), BEFORE_PICTURES);
        expect(result).toMatchObject({ status: 'stopped', at: 'preparing' });
        expect(saved(services)).toEqual(left);
        expect(await services.campaigns.runningCounts()).toEqual([]);

        services.clock.advanceMinutes(5);
        await saveTemplate(services, {}, next);
        const again = await reviewOf(services);
        expect(await confirm(services, again)).toEqual({ status: 'confirmed' });
        expect([saved(services), countOf(services)]).toEqual([next, next.length]);
      }
    },
  );

  it('AC-2: an old attempt that wakes up cannot change those of the new one', async () => {
    const services = await three();
    const { campaigns, clock } = services;
    const old = await reviewOf(services);
    const save = campaigns.savePictures.bind(campaigns);
    vi.spyOn(campaigns, 'savePictures').mockImplementationOnce(async (...values) => {
      clock.advanceMinutes(5);
      await loadCampaign(campaigns, 'one');
      await saveTemplate(services, {}, [tulip]);
      expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
      return save(...values);
    });
    expect(await confirm(services, old)).toMatchObject({
      status: 'elsewhere',
      campaign: { status: 'running', attemptId: '02'.repeat(16) },
    });
    expect([saved(services), countOf(services)]).toEqual([[tulip], 1]);
  });

  it.each(['startAttempt', 'changeRecipients', 'savePictures', 'finishAttempt'] as const)(
    'AC-1: are those of the review when the template changes elsewhere right before %s',
    async (step) => {
      const services = await three();
      const { campaigns } = services;
      await saveTemplate(services, {}, [rose, tulip]);
      const review = await reviewOf(services);
      const original = campaigns[step].bind(campaigns) as (...values: unknown[]) => unknown;
      vi.spyOn(campaigns, step).mockImplementationOnce((async (...values: unknown[]) => {
        await saveTemplate(services, {}, [lily]);
        return original(...values);
      }) as never);
      expect(await confirm(services, review)).toEqual({ status: 'confirmed' });
      expect((await services.templates.getWithPictures('spring'))?.pictures).toEqual([lily]);
      expect([saved(services), countOf(services)]).toEqual([[rose, tulip], 2]);
    },
  );

  it('count as progress of the attempt', async () => {
    const services = await three();
    const { campaigns, clock } = services;
    const save = campaigns.savePictures.bind(campaigns);
    vi.spyOn(campaigns, 'savePictures').mockImplementationOnce((...values) => {
      clock.advanceMinutes(4);
      return save(...values);
    });
    await stopAfter(services, await reviewOf(services), BEFORE_PICTURES + 1);
    clock.advanceMinutes(4);
    expect(await loadCampaign(campaigns, 'one')).toMatchObject({ status: 'preparing' });
  });

  it('are deleted with a draft', async () => {
    const services = await three();
    await stopAfter(services, await reviewOf(services), BEFORE_PICTURES + 1);
    services.clock.advanceMinutes(5);
    await loadCampaign(services.campaigns, 'one');
    expect(saved(services)).toEqual([rose]);
    await deleteDraft(services.campaigns, 'one');
    expect(saved(services)).toEqual([]);
  });
});

describe('EC-024 AC-4: leftovers of a stopped attempt', () => {
  it('replaces them, so that the list is exactly the new review', async () => {
    const services = await three();
    await stopAfter(services, await reviewOf(services), 3);
    expect(savedIds(services)).toEqual(['ana', 'bea', 'cleo']);
    services.clock.advanceMinutes(5);
    services.suppressions.entries.set('ana', { bouncedAt: services.clock.now() });
    await edit(services, 'cleo', 'Cleopatra');
    await services.customers.add(customer('dora'));

    const review = await reviewOf(services);
    expect(await confirm(services, review)).toEqual({ status: 'confirmed' });
    const saved = services.campaigns.recipients('one');
    expect(saved.map(({ id, firstName }) => [id, firstName])).toEqual([
      ['bea', 'bea'],
      ['cleo', 'Cleopatra'],
      ['dora', 'dora'],
    ]);
    // All of them belong to the second attempt.
    const attempts = new Set(saved.map(({ attemptId }) => attemptId));
    expect([...attempts]).toEqual(['02'.repeat(16)]);
    expect(services.campaigns.frozen('one')!.counts).toEqual(counts(3));
  });

  it('also removes more than fit into one step', async () => {
    const services = await many(900);
    await stopAfter(services, await reviewOf(services), 5);
    services.clock.advanceMinutes(5);
    await loadCampaigns(services.campaigns);
    await saveDraft(services, {
      audience: {
        ...everyone,
        everyone: false,
        customerIds: ['c10000'],
        linkCodes: ['codec10000'],
      },
    });
    expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
    expect(savedIds(services)).toEqual(['c10000']);
  });

  it('deletes them together with the draft', async () => {
    const services = await many(900);
    await stopAfter(services, await reviewOf(services), 5);
    services.clock.advanceMinutes(5);
    await loadCampaigns(services.campaigns);
    const remove = vi.spyOn(services.campaigns, 'removeLeftovers');
    // Stops before the draft is deleted, so that the names and addresses go first.
    vi.spyOn(services.campaigns, 'removeDraft').mockRejectedValueOnce(fakeError('unavailable'));
    await expect(deleteDraft(services.campaigns, 'one')).rejects.toThrow();
    expect(savedIds(services)).toEqual([]);
    expect(remove.mock.calls.map(([, ids]) => ids.length)).toEqual([400, 400, 100]);
    await deleteDraft(services.campaigns, 'one');
    expect(await loadCampaigns(services.campaigns)).toEqual([]);
  });

  it('does not delete a campaign that is being prepared or was confirmed', async () => {
    const services = await three();
    await stopAfter(services, await reviewOf(services), 3);
    const remove = () => deleteDraft(services.campaigns, 'one');
    expect(await remove()).toMatchObject({ id: 'one', status: 'preparing' });
    expect(savedIds(services)).toHaveLength(3);
    services.clock.advanceMinutes(5);
    await confirm(services, await reviewOf(services));
    expect(await remove()).toMatchObject({ id: 'one', status: 'running', counts: counts(3) });
    vi.spyOn(services.campaigns, 'getCampaign').mockRejectedValueOnce(fakeError('unavailable'));
    // The error of the deletion, not that of reading the status.
    await expect(remove()).rejects.toMatchObject({ code: 'permission-denied' });
    expect(savedIds(services)).toHaveLength(3);
    expect(await statusOf(services)).toBe('running');
  });
});

describe('EC-024 AC-5: two at once', () => {
  it('confirms once when two devices or a double press do it at the same moment', async () => {
    const services = await three();
    const review = await reviewOf(services);
    const results = await Promise.all([confirm(services, review), confirm(services, review)]);
    expect(results.map(({ status }) => status).sort()).toEqual(['confirmed', 'elsewhere']);
    expect(savedIds(services)).toEqual(['ana', 'bea', 'cleo']);
    expect(await services.campaigns.runningCounts()).toEqual([counts(3)]);
  });

  it('tells the second one that it was already confirmed, and changes nothing', async () => {
    const services = await three();
    const review = await reviewOf(services);
    await confirm(services, review);
    const saved = services.campaigns.recipients('one');
    expect(await confirm(services, review)).toMatchObject({
      status: 'elsewhere',
      campaign: { status: 'running', attemptId: '01'.repeat(16) },
    });
    expect(services.campaigns.recipients('one')).toEqual(saved);
  });

  it('tells the second one that it is being prepared', async () => {
    const services = await three();
    const review = await reviewOf(services);
    await stopAfter(services, review, 2);
    expect(await confirm(services, review)).toMatchObject({
      status: 'elsewhere',
      campaign: { status: 'preparing' },
    });
  });

  it('stops an old attempt that wakes up after a new one took over', async () => {
    const services = await many(900);
    const { campaigns, clock } = services;
    const old = await reviewOf(services);
    const change = campaigns.changeRecipients.bind(campaigns);
    let second: ConfirmResult | undefined;
    vi.spyOn(campaigns, 'changeRecipients').mockImplementationOnce(async (...values) => {
      // The first attempt sleeps here, while the owner confirms fewer people on another device.
      clock.advanceMinutes(5);
      await loadCampaign(campaigns, 'one');
      await services.customers.remove(customer('c10000'));
      second = await confirm(services, await reviewOf(services));
      return change(...values);
    });
    expect(await confirm(services, old)).toMatchObject({
      status: 'elsewhere',
      campaign: { status: 'running', attemptId: '02'.repeat(16) },
    });
    expect(second).toEqual({ status: 'confirmed' });
    expect(savedIds(services)).toHaveLength(899);
    expect(savedIds(services)).not.toContain('c10000');
  });

  it('does not finish an attempt that slept before its last step', async () => {
    const services = await three();
    const { campaigns, clock } = services;
    const finish = campaigns.finishAttempt.bind(campaigns);
    vi.spyOn(campaigns, 'finishAttempt').mockImplementationOnce(async (...values) => {
      clock.advanceMinutes(5);
      await loadCampaign(campaigns, 'one');
      return finish(...values);
    });
    expect(await confirm(services, await reviewOf(services))).toMatchObject({
      status: 'elsewhere',
      campaign: { status: 'draft' },
    });
    expect(await campaigns.runningCounts()).toEqual([]);
  });
});

describe('EC-024: something changed after the review', () => {
  type Change = (services: Fakes) => unknown;
  it.each<[string, string[], Change]>([
    ['the name', ['campaign'], (services) => saveDraft(services, { name: 'June sale' })],
    [
      'the choice of recipients',
      ['campaign', 'recipients'],
      (services) =>
        saveDraft(services, {
          audience: { ...everyone, everyone: false, customerIds: ['ana'], linkCodes: ['codeana'] },
        }),
    ],
    [
      'the text of the template',
      ['template'],
      (services) => saveTemplate(services, { text: 'Other' }),
    ],
    ['a picture', ['template'], (services) => saveTemplate(services, {}, [{ ...rose, alt: 'B' }])],
    [
      'the bytes of a picture',
      ['template'],
      (services) => saveTemplate(services, {}, [{ ...rose, data: new Uint8Array([1, 2, 4]) }]),
    ],
    ['a deleted template', ['template'], (services) => services.templates.remove('spring')],
    [
      'the business details',
      ['details'],
      (services) => services.business.save({ ...DETAILS, phone: '555 0100' }),
    ],
    ['a name', ['recipients'], (services) => edit(services, 'ana', 'Anna')],
    ['a new customer', ['recipients'], (services) => services.customers.add(customer('dora'))],
    [
      'an unsubscribed customer',
      ['recipients'],
      (services) => services.suppressions.entries.set('ana', { bouncedAt: services.clock.now() }),
    ],
    [
      'another sending account',
      ['sending-account'],
      (services) => {
        services.senders.chosen = 't';
      },
    ],
    [
      'no sending account',
      ['sending-account'],
      (services) => {
        services.senders.chosen = undefined;
      },
    ],
  ])('saves nothing after a change of %s', async (_name, changes, change) => {
    const services = await three();
    const review = await reviewOf(services);
    await change(services);
    expect(await confirm(services, review)).toEqual({ status: 'changed', changes });
    expect([await statusOf(services), savedIds(services)]).toEqual(['draft', []]);
    // The new review can show what is wrong now, or can be confirmed.
    expect((await openReview(services, 'one')).review).toBeDefined();
  });

  it('saves nothing when an excluded group was deleted, although the recipients are the same', async () => {
    const services = await three();
    await services.groups.add({ id: 'summer', name: 'Summer' });
    await saveDraft(services, { audience: { ...everyone, excludedGroupIds: ['summer'] } });
    const review = await reviewOf(services);
    await services.groups.remove('summer');
    expect(await confirm(services, review)).toEqual({ status: 'changed', changes: ['blocked'] });
    expect(await statusOf(services)).toBe('draft');
  });

  it('notices a draft that changes at the very last moment', async () => {
    const services = await three();
    const { campaigns } = services;
    const start = campaigns.startAttempt.bind(campaigns);
    vi.spyOn(campaigns, 'startAttempt').mockImplementationOnce(async (...values) => {
      await saveDraft(services, { name: 'June sale' });
      return start(...values);
    });
    expect(await confirm(services, await reviewOf(services))).toEqual({
      status: 'changed',
      changes: ['campaign'],
    });
    expect(await statusOf(services)).toBe('draft');
  });

  it('confirms when the template was saved again without a change, or nothing important is different', async () => {
    const services = await three();
    const review = await reviewOf(services);
    services.clock.advanceMinutes(1);
    await saveTemplate(services);
    services.dailyLimit.saved = 7;
    review.workedOut.recipients.reverse();
    expect(await confirm(services, review)).toEqual({ status: 'confirmed' });
  });

  it('says so when the draft was deleted', async () => {
    const services = await three();
    const review = await reviewOf(services);
    await deleteDraft(services.campaigns, 'one');
    expect(await confirm(services, review)).toEqual({ status: 'elsewhere', campaign: undefined });
  });
});

describe('EC-024: what may not be confirmed', () => {
  it('refuses a review that is too old, and one that is blocked, without reading anything', async () => {
    const services = await three();
    const review = await reviewOf(services);
    const reads = () => [services.campaigns.reads, services.customers.reads];
    const before = reads();
    const blocked = { ...review, details: { ...DETAILS, address: '' } };
    expect(await confirm(services, blocked)).toEqual({ status: 'refused' });
    expect(await confirm(services, { ...review, template: undefined })).toEqual({
      status: 'refused',
    });
    services.clock.advanceMinutes(15.1);
    expect(await confirm(services, review)).toEqual({ status: 'refused' });
    expect(reads()).toEqual(before);
    expect(await statusOf(services)).toBe('draft');
  });

  it('saves nothing when something cannot be read again', async () => {
    const services = await three();
    const review = await reviewOf(services);
    services.suppressions.offline = true;
    await expect(confirm(services, review)).rejects.toThrow('No connection.');
    expect(await statusOf(services)).toBe('draft');
  });
});

describe('EC-024: failures', () => {
  it('passes on that the free limit is used up, and nothing is sent', async () => {
    const services = await many(900);
    services.campaigns.problem = fakeError('resource-exhausted');
    const result = await stopAfter(services, await reviewOf(services), 3);
    const { problem } = services.campaigns;
    expect(result).toEqual({ status: 'stopped', at: 'preparing', error: problem });
    expect(await services.campaigns.runningCounts()).toEqual([]);
  });

  describe('when another device confirmed meanwhile', () => {
    type Step = 'startAttempt' | 'listRecipientIds' | 'changeRecipients' | 'finishAttempt';
    const STEPS: Step[] = ['startAttempt', 'listRecipientIds', 'changeRecipients', 'finishAttempt'];
    /** The other device confirms during this step, which then fails with a lost connection. */
    const overtake = async (step: Step, canRead: boolean) => {
      const services = await three();
      const { campaigns, clock } = services;
      const review = await reviewOf(services);
      vi.spyOn(campaigns, step).mockImplementationOnce(async () => {
        clock.advanceMinutes(5);
        await loadCampaign(campaigns, 'one');
        expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
        campaigns.stepsLeft = canRead ? Infinity : 0;
        throw campaigns.problem;
      });
      return { services, result: await confirm(services, review) };
    };

    it.each(STEPS)('says so after a failed %s', async (step) => {
      const { result } = await overtake(step, true);
      expect(result).toMatchObject({
        status: 'elsewhere',
        campaign: { status: 'running', attemptId: '02'.repeat(16) },
      });
    });

    it.each(STEPS)('does not guess after a failed %s without a status', async (step) => {
      const { services, result } = await overtake(step, false);
      expect(result).toEqual({ status: 'uncertain', error: services.campaigns.problem });
    });

    it('does not guess when only reading the status fails', async () => {
      const services = await three();
      const { campaigns } = services;
      const review = await reviewOf(services);
      vi.spyOn(campaigns, 'startAttempt').mockImplementationOnce(async () => {
        await confirm(services, review);
        campaigns.stepsLeft = 0;
        return 'not-a-draft';
      });
      expect(await confirm(services, review)).toEqual({
        status: 'uncertain',
        error: campaigns.problem,
      });
    });
  });

  it('says that it is a draft when a failed attempt was released meanwhile', async () => {
    const services = await three();
    const { campaigns, clock } = services;
    vi.spyOn(campaigns, 'finishAttempt').mockImplementationOnce(async () => {
      clock.advanceMinutes(5);
      await loadCampaign(campaigns, 'one');
      throw campaigns.problem;
    });
    expect(await confirm(services, await reviewOf(services))).toEqual({
      status: 'stopped',
      at: 'draft',
      error: campaigns.problem,
    });
  });

  /** The last step fails once, before or after it was saved, but the status can be read. */
  const failAtTheEnd = async (services: Fakes, isSaved: boolean) => {
    const { campaigns } = services;
    const review = await reviewOf(services);
    const finish = campaigns.finishAttempt.bind(campaigns);
    vi.spyOn(campaigns, 'finishAttempt').mockImplementationOnce(async (...values) => {
      if (isSaved) await finish(...values);
      throw campaigns.problem;
    });
    return confirm(services, review);
  };

  it('reads the status when the answer to the last step was lost', async () => {
    const saved = await three();
    expect(await failAtTheEnd(saved, true)).toEqual({ status: 'confirmed' });
    const lost = await three();
    expect(await failAtTheEnd(lost, false)).toEqual({
      status: 'stopped',
      at: 'last-step',
      error: lost.campaigns.problem,
    });
    expect(await lost.campaigns.runningCounts()).toEqual([]);
  });

  it('EC-027: is confirmed when the job already sent everything before the answer came', async () => {
    const services = await three();
    const { campaigns } = services;
    const finish = campaigns.finishAttempt.bind(campaigns);
    vi.spyOn(campaigns, 'finishAttempt').mockImplementationOnce(async (...values) => {
      await finish(...values);
      campaigns.endSending('one', { ...counts(3), sent: 3 });
      throw campaigns.problem;
    });
    expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
    expect(await statusOf(services)).toBe('finished');
    // Nothing is waiting any more.
    expect(await campaigns.runningCounts()).toEqual([]);
  });

  it('says that the campaign is confirmed when the last step only sees its own success', async () => {
    const services = await three();
    const { campaigns } = services;
    const finish = campaigns.finishAttempt.bind(campaigns);
    vi.spyOn(campaigns, 'finishAttempt').mockImplementationOnce(async (...values) => {
      await finish(...values);
      // As when the connection repeats a step whose answer was lost.
      return finish(...values);
    });
    expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
  });
});

describe('EC-024: opening', () => {
  it('opens a new review after a stopped attempt, but not before 5 minutes', async () => {
    const services = await three();
    await stopAfter(services, await reviewOf(services), 1);
    expect(await openReview(services, 'one')).toMatchObject({ campaign: { status: 'preparing' } });
    services.clock.advanceMinutes(5);
    expect((await openReview(services, 'one')).review?.draft.name).toBe('May sale');
  });

  it('finds nothing when the draft is deleted while its review is opened', async () => {
    const services = await three();
    await stopAfter(services, await reviewOf(services), 1);
    services.clock.advanceMinutes(5);
    const { campaigns } = services;
    const release = campaigns.releaseStopped.bind(campaigns);
    vi.spyOn(campaigns, 'releaseStopped').mockImplementationOnce(async (id) => {
      const result = await release(id);
      await deleteDraft(campaigns, id);
      return result;
    });
    expect(await openReview(services, 'one')).toEqual({ campaign: undefined });
  });

  it('does not call a campaign deleted that another device confirms while its review is opened', async () => {
    const services = await three();
    const old = await reviewOf(services);
    await stopAfter(services, old, 1);
    services.clock.advanceMinutes(5);
    const { campaigns } = services;
    const release = campaigns.releaseStopped.bind(campaigns);
    vi.spyOn(campaigns, 'releaseStopped').mockImplementationOnce(async (id) => {
      const result = await release(id);
      // This device sleeps here.
      expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
      return result;
    });
    expect(await confirm(services, old)).toMatchObject({
      status: 'elsewhere',
      campaign: { status: 'running' },
    });
  });

  describe('when its status changes right after it became a draft again', () => {
    type Change = (services: Fakes) => Promise<unknown>;
    const start: Change = ({ campaigns }) => campaigns.startAttempt('one', 'other', () => true);
    /** A stopped attempt. This device releases it, and sleeps while `change` happens. */
    const wake = async (change: Change, isAlways = false) => {
      const services = await three();
      const { campaigns, clock } = services;
      const old = await reviewOf(services);
      await stopAfter(services, old, 1);
      clock.advanceMinutes(5);
      const release = campaigns.releaseStopped.bind(campaigns);
      const spy = vi.spyOn(campaigns, 'releaseStopped');
      const sleep = async (id: string) => {
        const result = await release(id);
        await change(services);
        return result;
      };
      if (isAlways) spy.mockImplementation(sleep);
      else spy.mockImplementationOnce(sleep);
      return { services, old };
    };
    const startAndStop: Change = async (services) => {
      await start(services);
      services.clock.advanceMinutes(5);
    };
    const confirmElsewhere: Change = async (services) => {
      expect(await confirm(services, await reviewOf(services))).toEqual({ status: 'confirmed' });
    };

    it.each<[string, Change]>([
      ['preparing', start],
      ['running', confirmElsewhere],
    ])('shows that it is %s', async (status, change) => {
      const opening = await wake(change);
      const opened = await openReview(opening.services, 'one');
      expect(opened).toMatchObject({ campaign: { id: 'one', status } });
      const confirming = await wake(change);
      expect(await confirm(confirming.services, confirming.old)).toMatchObject({
        status: 'elsewhere',
        campaign: { id: 'one', status },
      });
    });

    it('says that it was deleted only when it was', async () => {
      const { services, old } = await wake(({ campaigns }) => deleteDraft(campaigns, 'one'));
      expect(await confirm(services, old)).toEqual({ status: 'elsewhere', campaign: undefined });
    });

    it('opens it when it is a draft once more', async () => {
      const { services } = await wake(startAndStop);
      expect((await openReview(services, 'one')).review?.draft.name).toBe('May sale');
    });

    it('fails after three tries, and saves nothing, when it never stays the same', async () => {
      const message = 'The status of the campaign keeps changing.';
      const opening = await wake(startAndStop, true);
      const read = vi.spyOn(opening.services.campaigns, 'getDraft');
      await expect(openReview(opening.services, 'one')).rejects.toThrow(message);
      expect(read).toHaveBeenCalledTimes(3);
      const { services, old } = await wake(startAndStop, true);
      await expect(confirm(services, old)).rejects.toThrow(message);
      expect(savedIds(services)).toEqual([]);
      expect(await services.campaigns.runningCounts()).toEqual([]);
    });

    it('fails when the status cannot be read', async () => {
      const { services } = await wake(({ campaigns }) => {
        vi.spyOn(campaigns, 'getCampaign').mockRejectedValueOnce(campaigns.problem);
        return start(services);
      });
      await expect(openReview(services, 'one')).rejects.toBe(services.campaigns.problem);
    });
  });

  it('shows all campaigns when a stopped one cannot be made a draft', async () => {
    const services = await three();
    await stopAfter(services, await reviewOf(services), 1);
    services.clock.advanceMinutes(5);
    await saveDraft(services, {}, 'two');
    vi.spyOn(services.campaigns, 'releaseStopped').mockRejectedValue(
      fakeError('resource-exhausted'),
    );
    const campaigns = await loadCampaigns(services.campaigns);
    expect(campaigns.map(({ id, status }) => [id, status])).toEqual([
      ['one', 'preparing'],
      ['two', 'draft'],
    ]);
  });

  describe('when a campaign changes after it was read as "preparing"', () => {
    type Change = (services: Fakes) => Promise<unknown>;
    const finish: Change = async ({ campaigns }) => {
      await campaigns.finishAttempt('one', '01'.repeat(16), {
        template: { ...CONTENT, updatedAt: new Date(0) },
        details: DETAILS,
        counts: counts(3),
        pictureCount: 0,
        confirmedBy: 'owner@example.com',
      });
    };
    const remove: Change = async ({ campaigns, clock }) => {
      clock.advanceMinutes(5);
      await loadCampaign(campaigns, 'one');
      await deleteDraft(campaigns, 'one');
    };
    /** `change` happens just before this device tries to make it a draft again. */
    const changing = async (change: Change, fails: boolean) => {
      const services = await three();
      const { campaigns } = services;
      await stopAfter(services, await reviewOf(services), 2);
      await saveDraft(services, {}, 'two');
      const release = campaigns.releaseStopped.bind(campaigns);
      vi.spyOn(campaigns, 'releaseStopped').mockImplementationOnce(async (id) => {
        await change(services);
        if (fails) throw campaigns.problem;
        return release(id);
      });
      return campaigns;
    };

    it.each([false, true])('shows that it was confirmed (release fails: %s)', async (fails) => {
      const running = { id: 'one', status: 'running', counts: counts(3) };
      expect(await loadCampaign(await changing(finish, fails), 'one')).toMatchObject(running);
      expect(await loadCampaigns(await changing(finish, fails))).toMatchObject([
        running,
        { id: 'two', status: 'draft' },
      ]);
    });

    it.each([false, true])('does not show a deleted one (release fails: %s)', async (fails) => {
      expect(await loadCampaign(await changing(remove, fails), 'one')).toBeUndefined();
      expect(await loadCampaigns(await changing(remove, fails))).toMatchObject([{ id: 'two' }]);
    });

    it('still lists all campaigns when it cannot be read again', async () => {
      const campaigns = await changing(finish, true);
      const get = vi.spyOn(campaigns, 'getCampaign').mockRejectedValue(campaigns.problem);
      get.mockClear();
      expect(await loadCampaigns(campaigns)).toMatchObject([
        { id: 'one', status: 'preparing' },
        { id: 'two', status: 'draft' },
      ]);
      // Only the one that was being prepared was read again.
      expect(get.mock.calls).toEqual([['one']]);
    });

    it('fails to open it when it cannot be read again', async () => {
      const campaigns = await changing(async (services) => {
        await finish(services);
        vi.spyOn(services.campaigns, 'getCampaign').mockRejectedValueOnce(campaigns.problem);
      }, true);
      await expect(loadCampaign(campaigns, 'one')).rejects.toBe(campaigns.problem);
    });
  });

  it('finds no campaign that does not exist', async () => {
    const services = await three();
    expect(await loadCampaign(services.campaigns, 'other')).toBeUndefined();
    expect(await services.campaigns.releaseStopped('other')).toBe(false);
  });
});
