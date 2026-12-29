import { describe, expect, it } from 'vitest';
import type { Campaign, ConfirmedCampaign } from './campaigns.ts';
import { controlCampaign, mayControl, type Control } from './control.ts';

type Status = Campaign['status'];

/** One campaign, in which `meanwhile` happens right before the change is saved. */
const storeWith = (status: Status | undefined, meanwhile?: Status) => {
  const saved = { status };
  const changeStatus = (_id: string, from: readonly Status[], to: ConfirmedCampaign['status']) => {
    saved.status = meanwhile ?? saved.status;
    if (saved.status && from.includes(saved.status)) saved.status = to;
    return Promise.resolve(saved.status);
  };
  return { saved, changeStatus };
};

const ALL: Control[] = ['pause', 'resume', 'cancel'];

describe('EC-032: controlling a campaign', () => {
  it.each<[ConfirmedCampaign['status'], Control[]]>([
    ['running', ['pause', 'cancel']],
    ['paused', ['resume', 'cancel']],
    ['cancelled', []],
    ['finished', []],
  ])('a campaign that is %s offers %j', (status, expected) => {
    expect(ALL.filter((control) => mayControl(status, control))).toEqual(expected);
  });

  it.each<[Control, Status | undefined, Status | undefined, object]>([
    ['pause', 'running', 'paused', { status: 'done' }],
    ['pause', 'paused', 'paused', { status: 'done' }],
    ['pause', 'cancelled', 'cancelled', { status: 'refused', now: 'cancelled' }],
    ['pause', 'finished', 'finished', { status: 'refused', now: 'finished' }],
    ['pause', 'draft', 'draft', { status: 'refused', now: 'draft' }],
    ['pause', undefined, undefined, { status: 'refused', now: undefined }],
    ['resume', 'paused', 'running', { status: 'done' }],
    ['resume', 'running', 'running', { status: 'done' }],
    ['resume', 'cancelled', 'cancelled', { status: 'refused', now: 'cancelled' }],
    ['resume', 'finished', 'finished', { status: 'refused', now: 'finished' }],
    ['resume', 'preparing', 'preparing', { status: 'refused', now: 'preparing' }],
    ['cancel', 'running', 'cancelled', { status: 'done' }],
    ['cancel', 'paused', 'cancelled', { status: 'done' }],
    ['cancel', 'cancelled', 'cancelled', { status: 'done' }],
    ['cancel', 'finished', 'finished', { status: 'refused', now: 'finished' }],
    ['cancel', 'draft', 'draft', { status: 'refused', now: 'draft' }],
  ])('"%s" on a campaign that is %s leaves it %s', async (control, before, after, result) => {
    const store = storeWith(before);
    expect(await controlCampaign(store, 'one', control)).toEqual(result);
    expect(store.saved.status).toBe(after);
  });

  it('looks at the status when it saves, because another device can be faster', async () => {
    const store = storeWith('running', 'cancelled');
    expect(await controlCampaign(store, 'one', 'pause')).toEqual({
      ...{ status: 'refused', now: 'cancelled' },
    });
    expect(store.saved.status).toBe('cancelled');
  });
});
