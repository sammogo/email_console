/** EC-046: pictures come back exactly as they were, together with their template or campaign. */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  fakeBackupFile,
  fakeCampaign,
  fakeCounts,
  fakePicture,
  fakeTemplate,
  hashOf,
} from '../../adapters/fakes/fake-records.ts';
import { preparePicture, type PictureOpener } from '../templates/pictures.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup } from './read-backup.ts';
import { summarize } from './restore-summary.ts';
import { restore } from './restore.ts';

const sha256 = (text: string) => Promise.resolve(hashOf(text));
const clock = new FakeClock();
const always = () => true;
const LATER = new Date('2026-01-04T10:00:00.000Z');

let before: FakeBackups;
let now: FakeBackups;
beforeEach(() => {
  before = new FakeBackups();
  now = new FakeBackups();
});
const plan = async () => {
  const opened = await openBackup(new Blob([await fakeBackupFile(before)]), sha256);
  if (opened.status !== 'opened') throw new Error(opened.status);
  return (await planRestore({ backups: now, clock }, opened.backup, always))!;
};
const run = async (planned = plan()) => {
  const ready = await planned;
  const result = await restore({ backups: now, clock, sha256 }, ready, always, () => {});
  expect(result).toEqual({ status: 'done' });
  return summarize(ready);
};
const at = (path: string) => now.records.get(path);
const put = (to: FakeBackups, owner: string, ...pictures: (object | undefined)[]) =>
  pictures.forEach((picture, index) => {
    if (picture) to.records.set(`${owner}/pictures/${index + 1}`, { ...picture });
  });
const picturesAt = (owner: string) => [1, 2, 3].map((number) => at(`${owner}/pictures/${number}`));
/** The largest picture, with every possible byte in it. */
const large = () => {
  const data = Uint8Array.from({ length: 100 * 1024 }, (_, index) => (index * 7) % 256);
  data.set([0xff, 0xd8, 0xff]);
  return fakePicture(1, { data, alt: 'Été "🌷"', position: 'below', width: 1, height: 4000 });
};
const finished = (pictureCount: number) =>
  fakeCampaign('May', 'finished', { counts: fakeCounts(1, { sent: 1 }), pictureCount });

it('AC-4: everything is the same in an empty database, to the byte', async () => {
  const all = [large(), fakePicture(2), fakePicture(3, { position: 'below' })];
  before.records.set('templates/spring', fakeTemplate('Spring'));
  put(before, 'templates/spring', ...all);
  before.records.set('campaigns/may', finished(3));
  put(before, 'campaigns/may', ...all);
  const { tallies, writes, withoutPictures } = await run();
  expect(picturesAt('templates/spring')).toEqual(all);
  expect(picturesAt('campaigns/may')).toEqual(all);
  expect(now.records).toEqual(before.records);
  expect(tallies.pictures).toEqual({ add: 6, change: 0, same: 0 });
  expect([writes, withoutPictures]).toEqual([8, []]);
  // The pictures of a campaign come before it, and those of a template together with it.
  expect(now.saved).toEqual([
    ['templates/spring', ...[1, 2, 3].map((one) => `templates/spring/pictures/${one}`)],
    [1, 2, 3].map((one) => `campaigns/may/pictures/${one}`),
    ['campaigns/may'],
  ]);
  expect((await run()).writes).toBe(0);
});

it.each<[string, string, number, number]>([
  ['the smallest one', 'x', 1, 1],
  ['a very wide one', 'Line one\r\n\tline two \u0000\u0085\u2028 end', 9000, 3],
  ['a very high one', '👩‍👩‍👧 e\u0301 \u200f\u05e9\u05dc\u05d5\u05dd\u200e \ufeffnews\u00a0', 7, 9000],
  ['the longest description', '🌷'.repeat(100), 1000, 750],
  ['JSON and HTML', `{"$bytes":"x"} <img src=x> \\u0000 "'&`, 400, 300],
  ['half of an emoji', 'A \ud83c rose', 400, 300],
])('AC-4: accepts whatever the app itself saves: %s', async (_name, alt, width, height) => {
  const data = new Uint8Array([0xff, 0xd8, 0xff, 0]);
  const opener: PictureOpener = {
    open: () => Promise.resolve({ width, height, toJpeg: () => Promise.resolve(data) }),
  };
  const file = new Blob([data]);
  const prepared = await preparePicture(opener, { file, alt, position: 'below' }, 0);
  if (prepared.status !== 'ready') throw new Error(prepared.reason);
  before.records.set('templates/spring', fakeTemplate('Spring'));
  put(before, 'templates/spring', prepared.picture);
  await run();
  expect(at('templates/spring/pictures/1')).toEqual(prepared.picture);
});

describe('a template that still exists', () => {
  it.each<[string, (object | undefined)[], (object | undefined)[], number]>([
    ['another picture', [fakePicture(1)], [fakePicture(2)], 1],
    ['another description', [fakePicture(1)], [fakePicture(1, { alt: 'Other' })], 1],
    ['another position', [fakePicture(1)], [fakePicture(1, { position: 'below' })], 1],
    ['none, as after an earlier restore', [fakePicture(1), fakePicture(2)], [], 2],
    ['more pictures', [fakePicture(1)], [fakePicture(1), fakePicture(2), fakePicture(3)], 2],
    ['pictures that the backup does not have', [], [fakePicture(1)], 1],
    ['a damaged picture', [fakePicture(1)], [{ data: 'text' }], 1],
    ['the same', [fakePicture(1), fakePicture(2)], [fakePicture(1), fakePicture(2)], 0],
  ])('has the pictures of the backup afterwards: %s', async (_name, saved, current, writes) => {
    // A new time alone is no change of the text.
    before.records.set('templates/spring', fakeTemplate('Spring'));
    now.records.set('templates/spring', fakeTemplate('Spring', { updatedAt: LATER }));
    put(before, 'templates/spring', ...saved);
    put(now, 'templates/spring', ...current);
    const summary = await run();
    expect(summary.writes).toBe(writes);
    expect(summary.tallies.templates.change).toBe(Math.min(writes, 1));
    expect(now.saved.flat()).toHaveLength(writes);
    expect(now.saved.length).toBeLessThanOrEqual(1);
    expect(picturesAt('templates/spring')).toEqual([0, 1, 2].map((index) => saved[index]));
    expect(at('templates/spring')).toEqual(fakeTemplate('Spring', { updatedAt: LATER }));
  });

  it('gets the text and the pictures in one step', async () => {
    before.records.set('templates/spring', fakeTemplate('Spring'));
    now.records.set('templates/spring', fakeTemplate('Other'));
    put(before, 'templates/spring', fakePicture(1));
    put(now, 'templates/spring', fakePicture(2), fakePicture(3));
    await run();
    const paths = [
      'templates/spring',
      'templates/spring/pictures/1',
      'templates/spring/pictures/2',
    ];
    expect(now.saved).toEqual([paths]);
    expect(at('templates/spring')).toEqual(fakeTemplate('Spring'));
  });

  it('gets no pictures when it is deleted after the plan was made', async () => {
    before.records.set('templates/spring', fakeTemplate('Spring'));
    put(before, 'templates/spring', fakePicture(1));
    now.records.set('templates/spring', fakeTemplate('Spring'));
    const planned = await plan();
    now.records.delete('templates/spring');
    await run(Promise.resolve(planned));
    expect([...now.records.keys()]).toEqual([]);
  });

  it('compares with the pictures that are there in the step itself', async () => {
    before.records.set('templates/spring', fakeTemplate('Spring'));
    put(before, 'templates/spring', fakePicture(1));
    now.records.set('templates/spring', fakeTemplate('Spring'));
    const planned = await plan();
    put(now, 'templates/spring', fakePicture(1), fakePicture(2));
    await run(Promise.resolve(planned));
    expect(now.saved).toEqual([['templates/spring/pictures/2']]);
    expect(picturesAt('templates/spring')).toEqual([fakePicture(1), undefined, undefined]);
  });
});

it('saves at most 5 templates in one step, because of their pictures', async () => {
  for (let index = 0; index < 6; index++) {
    before.records.set(`templates/t${index}`, fakeTemplate(`T ${index}`));
    put(before, `templates/t${index}`, fakePicture(1), fakePicture(2), fakePicture(3));
  }
  await run();
  expect(now.saved.map(({ length }) => length)).toEqual([20, 4]);
  expect(now.records).toEqual(before.records);
});

describe('the pictures of a campaign', () => {
  it('do not change when it still exists', async () => {
    before.records.set('campaigns/may', finished(1));
    put(before, 'campaigns/may', fakePicture(1));
    now.records.set('campaigns/may', finished(1));
    put(now, 'campaigns/may', fakePicture(2));
    const { writes, tallies } = await run();
    expect([writes, tallies.pictures]).toEqual([0, { add: 0, change: 0, same: 1 }]);
    expect(at('campaigns/may/pictures/1')).toEqual(fakePicture(2));
  });

  it('are saved only once when a restore stopped before the campaign', async () => {
    before.records.set('campaigns/may', finished(2));
    put(before, 'campaigns/may', fakePicture(1), fakePicture(2));
    put(now, 'campaigns/may', fakePicture(1));
    const { tallies, writes } = await run();
    expect([tallies.pictures, writes]).toEqual([{ add: 1, change: 0, same: 1 }, 2]);
    expect(now.saved).toEqual([['campaigns/may/pictures/2'], ['campaigns/may']]);
  });

  it('are not saved when another device brings it back meanwhile', async () => {
    before.records.set('campaigns/may', finished(1));
    put(before, 'campaigns/may', fakePicture(1));
    const planned = await plan();
    now.records.set('campaigns/may', { status: 'cancelled' });
    await run(Promise.resolve(planned));
    expect(now.saved).toEqual([]);
  });
});
