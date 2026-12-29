import { describe, expect, it } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import {
  campaignName,
  changeDraft,
  createDraft,
  createTemplateForDraft,
  deletedParts,
  draftProblem,
  EMPTY_DRAFT,
  hasRecipients,
  isReadyForReview,
  newCampaignId,
  type DraftContent,
} from './drafts.ts';
import type { Audience } from './recipients.ts';

const NOBODY = EMPTY_DRAFT.audience;
const existing = { templates: [{ id: 'spring' }], groups: [{ id: 'loyal' }, { id: 'summer' }] };
const complete: DraftContent = {
  name: 'Spring news',
  templateId: 'spring',
  audience: { ...NOBODY, groupIds: ['loyal'], excludedGroupIds: ['summer'] },
};
const created = { id: 'one', createdBy: 'Owner@Example.com' };
/** An audience with this many selected customers. */
const selected = (count: number): Audience => ({
  ...NOBODY,
  customerIds: Array.from({ length: count }, (_, index) => `customer ${index}`),
  linkCodes: Array.from({ length: count }, (_, index) => `code ${index}`),
});

describe('EC-021 AC-1: saving a draft', () => {
  it('keeps everything that was chosen, and who made it when', async () => {
    const services = fakeServices();
    const typed = { ...complete, name: '  Spring \n news ' };
    expect(await createDraft(services, created, typed)).toBe('saved');
    expect(await services.campaigns.getDraft('one')).toEqual({
      ...complete,
      id: 'one',
      createdBy: 'owner@example.com',
      createdAt: services.clock.now(),
    });
  });

  it('can be incomplete', async () => {
    const services = fakeServices();
    expect(await createDraft(services, created, EMPTY_DRAFT)).toBe('saved');
    expect(await services.campaigns.getDraft('one')).toMatchObject(EMPTY_DRAFT);
  });

  it('makes one draft with its first time when it is repeated after a lost reply', async () => {
    const services = fakeServices();
    const first = services.clock.now();
    await createDraft(services, created, EMPTY_DRAFT);
    services.clock.advanceMinutes(5);
    await createDraft(services, created, complete);
    expect(await services.campaigns.listDrafts()).toEqual([
      { ...complete, id: 'one', createdBy: 'owner@example.com', createdAt: first },
    ]);
  });

  it('changes only the content of a saved draft', async () => {
    const services = fakeServices();
    const first = services.clock.now();
    await createDraft(services, created, EMPTY_DRAFT);
    services.clock.advanceMinutes(5);
    expect(await changeDraft(services, 'one', { ...complete, name: ' Spring  news ' })).toBe(
      'saved',
    );
    expect(await services.campaigns.getDraft('one')).toEqual({
      ...complete,
      id: 'one',
      createdBy: 'owner@example.com',
      createdAt: first,
    });
  });

  it('does not bring back a deleted draft', async () => {
    const services = fakeServices();
    await createDraft(services, created, complete);
    await services.campaigns.removeDraft('one');
    expect(await changeDraft(services, 'one', complete)).toBe('missing');
    expect(await services.campaigns.listDrafts()).toEqual([]);
  });
});

describe('EC-047: a new template for a draft', () => {
  const news = { ...EMPTY_TEMPLATE, name: ' News ', subject: 'Hello', text: 'Hi' };
  const rose: TemplatePicture = {
    data: new Uint8Array([1]),
    type: 'image/jpeg',
    width: 10,
    height: 10,
    alt: ' A  rose ',
    position: 'above',
  };
  const setUp = async () => {
    const services = fakeServices();
    await createDraft(services, created, complete);
    const template = { ...news, name: 'News', id: 'new', updatedAt: services.clock.now() };
    return { services, template, before: await services.campaigns.getDraft('one') };
  };

  it('AC-1, AC-3: saves the template with its pictures and changes only the choice', async () => {
    const { services, template, before } = await setUp();
    expect(await createTemplateForDraft(services, 'one', 'new', news, [rose])).toEqual({
      status: 'saved',
      template,
      isChosen: true,
    });
    expect(await services.templates.getWithPictures('new')).toEqual({
      template,
      pictures: [{ ...rose, alt: 'A rose' }],
    });
    expect(await services.campaigns.listDrafts()).toEqual([{ ...before, templateId: 'new' }]);
  });

  it('keeps recipients that were changed on another device meanwhile', async () => {
    const { services } = await setUp();
    const changed = { ...complete, name: 'Changed', audience: selected(2) };
    await changeDraft(services, 'one', changed);
    await createTemplateForDraft(services, 'one', 'new', news, []);
    expect(await services.campaigns.getDraft('one')).toMatchObject({
      ...changed,
      templateId: 'new',
    });
  });

  it('AC-6: keeps only the template when the draft is gone', async () => {
    const { services, template } = await setUp();
    await services.campaigns.removeDraft('one');
    expect(await createTemplateForDraft(services, 'one', 'new', news, [])).toEqual({
      status: 'saved',
      template,
      isChosen: false,
    });
    expect(await services.templates.list()).toEqual([template]);
    expect(await services.campaigns.listDrafts()).toEqual([]);
  });

  it('makes one template when it is repeated after a lost reply', async () => {
    const { services, template } = await setUp();
    await createTemplateForDraft(services, 'one', 'new', news, []);
    await createTemplateForDraft(services, 'one', 'new', news, []);
    expect(await services.templates.list()).toEqual([template]);
  });

  it('saves nothing when the template has a problem', async () => {
    const { services, before } = await setUp();
    const wrong = { ...news, text: '{{nickname}}' };
    expect(await createTemplateForDraft(services, 'one', 'new', wrong, [])).toEqual({
      status: 'refused',
      problems: [{ kind: 'unknown', text: '{{nickname}}', place: 'text' }],
    });
    expect(await services.templates.list()).toEqual([]);
    expect(await services.campaigns.listDrafts()).toEqual([before]);
  });
});

describe('EC-021: the limits', () => {
  it.each<[string, DraftContent, ReturnType<typeof draftProblem>]>([
    ['nothing', EMPTY_DRAFT, undefined],
    ['100 characters', { ...complete, name: `${'a'.repeat(100)}  ` }, undefined],
    ['101 characters', { ...complete, name: 'a'.repeat(101) }, 'name-too-long'],
    ['1,500 customers', { ...complete, audience: selected(1500) }, undefined],
    ['1,501 customers', { ...complete, audience: selected(1501) }, 'too-many-customers'],
  ])('checks %s', async (_name, content, problem) => {
    expect(draftProblem(content)).toBe(problem);
    const services = fakeServices();
    expect(await createDraft(services, created, content)).toBe(problem ?? 'saved');
    expect(await services.campaigns.listDrafts()).toHaveLength(problem ? 0 : 1);
    await services.campaigns.removeDraft('one');
    await createDraft(services, created, EMPTY_DRAFT);
    expect(await changeDraft(services, 'one', content)).toBe(problem ?? 'saved');
    const saved = await services.campaigns.getDraft('one');
    expect(saved?.audience).toEqual(problem ? NOBODY : content.audience);
  });
});

it('EC-021: a campaign without a name is called "Untitled campaign"', () => {
  expect(campaignName(EMPTY_DRAFT)).toBe('Untitled campaign');
  expect(campaignName(complete)).toBe('Spring news');
});

it('EC-021: makes a random ID of 128 bits', () => {
  expect(newCampaignId((count) => new Uint8Array(count).fill(171))).toBe('ab'.repeat(16));
});

it.each<[string, Partial<Audience>, boolean]>([
  ['nothing', {}, false],
  ['only an excluded group', { excludedGroupIds: ['loyal'] }, false],
  ['everyone', { everyone: true }, true],
  ['a group', { groupIds: ['loyal'] }, true],
  ['a customer', selected(1), true],
])('EC-021 AC-5: knows whether %s chooses somebody', (_name, audience, expected) => {
  expect(hasRecipients({ ...NOBODY, ...audience })).toBe(expected);
});

describe('EC-021: what "Review" needs', () => {
  it('is a name, a template and recipients that all exist', () => {
    expect(isReadyForReview(complete, existing)).toBe(true);
    const everyone = { ...complete, audience: { ...NOBODY, everyone: true } };
    expect(isReadyForReview(everyone, { ...existing, groups: [] })).toBe(true);
  });

  it.each<[string, Partial<DraftContent>]>([
    ['no name', { name: '' }],
    ['only spaces as a name', { name: '  ' }],
    ['a name that is too long', { name: 'a'.repeat(101) }],
    ['no template', { templateId: '' }],
    ['no recipients', { audience: NOBODY }],
    ['too many customers', { audience: selected(1501) }],
  ])('is not there with %s', (_name, change) => {
    expect(isReadyForReview({ ...complete, ...change }, existing)).toBe(false);
  });

  const none = { template: false, chosenGroup: false, excludedGroup: false };
  it.each<[string, DraftContent, object]>([
    ['the template', { ...complete, templateId: 'gone' }, { template: true }],
    [
      'one of the chosen groups',
      { ...complete, audience: { ...NOBODY, groupIds: ['loyal', 'gone'] } },
      { chosenGroup: true },
    ],
    [
      'one of the excluded groups',
      {
        ...complete,
        audience: { ...NOBODY, everyone: true, excludedGroupIds: ['gone', 'loyal'] },
      },
      { excludedGroup: true },
    ],
  ])('is not there after %s was deleted', (_name, content, deleted) => {
    expect(deletedParts(content, existing)).toEqual({ ...none, ...deleted });
    expect(isReadyForReview(content, existing)).toBe(false);
  });

  it('nothing counts as deleted when nothing is chosen', () => {
    expect(deletedParts(EMPTY_DRAFT, { templates: [], groups: [] })).toEqual(none);
    expect(deletedParts(complete, existing)).toEqual(none);
  });
});
