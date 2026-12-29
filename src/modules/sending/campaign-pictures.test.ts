import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { picturesOf } from './campaign-pictures.ts';
import { JobError, type JobProblem } from './job-problem.ts';

const PATH = 'campaigns/one';
const picture = (content: number): TemplatePicture => ({
  data: new Uint8Array([255, content]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: `Picture ${content}`,
  position: content === 1 ? 'above' : 'below',
});
const [first, second, third] = [picture(1), picture(2), picture(3)];

/** A campaign with these pictures, of which the owner confirmed `pictureCount`. */
const setUp = (pictures: object[], pictureCount = pictures.length, problem: unknown = null) => {
  const store = new FakeJobDatabase(new FakeClock());
  store.put(PATH, { name: 'Spring', ...(problem !== null && { problem }) });
  // The order of saving must not matter.
  [...pictures.entries()].reverse().forEach(([index, data]) => {
    store.put(`${PATH}/pictures/${index + 1}`, { ...data });
  });
  const { updateTime } = store.read([PATH])[0]!;
  store.reads = 0;
  const campaign = { path: PATH, updateTime, pictureCount, problem };
  return { store, campaign, get: () => picturesOf(store, campaign) };
};
const problem = (name: JobProblem) => expect.objectContaining({ problem: name }) as Error;

describe('EC-044: picturesOf', () => {
  it('returns the pictures in their order, reads each once and saves nothing', () => {
    const { store, get } = setUp([first, second, third]);
    expect(get()).toEqual([first, second, third]);
    expect([store.reads, store.writes]).toEqual([3, 0]);
  });

  it('reads nothing for a campaign without pictures', () => {
    const { store, get } = setUp([first], 0);
    expect(get()).toEqual([]);
    expect([store.reads, store.writes]).toEqual([0, 0]);
  });

  it.each<[string, object[], number]>([
    ['none of them is there', [], 1],
    ['the last one is missing', [first], 2],
    ['the first one is missing', [{ status: 'gone' }, second], 2],
    ['there is one too many', [first, second], 1],
    // A value of an unknown kind leaves a record without data.
    ['one cannot be read', [first, {}], 2],
    ['one has another type', [{ ...first, type: 'image/png' }], 1],
    ['one has no bytes', [{ ...first, data: new Uint8Array() }], 1],
    ['the bytes are a text', [{ ...first, data: 'AAAA' }], 1],
    ['the width is a text', [{ ...first, width: '10' }], 1],
    ['the width is 0', [{ ...first, width: 0 }], 1],
    ['the description is no text', [{ ...first, alt: 5 }], 1],
    ['the description is empty', [{ ...first, alt: ' ' }], 1],
    ['the position is unknown', [{ ...first, position: 'left' }], 1],
  ])('AC-6: refuses all of them when %s, and saves why', (_name, pictures, count) => {
    const { store, get } = setUp(pictures, count);
    expect(get).toThrow(problem('damaged-pictures'));
    expect(store.data(PATH)).toEqual({ name: 'Spring', problem: 'damaged-pictures' });
    expect(store.writes).toBe(1);
  });

  it('AC-6: does not save the same problem again', () => {
    const { store, get } = setUp([], 1, 'damaged-pictures');
    expect(get).toThrow(problem('damaged-pictures'));
    expect(store.writes).toBe(0);
  });

  it('AC-6: removes the problem when the pictures are whole again', () => {
    const { store, campaign, get } = setUp([first], 1, 'damaged-pictures');
    expect(get()).toEqual([first]);
    expect(store.data(PATH)).toEqual({ name: 'Spring', problem: null });
    // The results of the emails are saved with this time.
    expect(campaign.updateTime).toBe(store.read([PATH])[0]!.updateTime);
    expect(campaign.problem).toBeNull();
  });

  it('EC-031: this run knows the problem, also when it could not be saved', () => {
    const { campaign, get } = setUp([], 1);
    expect(get).toThrow(problem('damaged-pictures'));
    expect(campaign.problem).toBe('damaged-pictures');
    const other = setUp([], 1);
    other.store.put(PATH, { name: 'Changed' });
    expect(other.get).toThrow(problem('damaged-pictures'));
    expect(other.store.data(PATH)).toEqual({ name: 'Changed' });
    expect(other.campaign.problem).toBe('damaged-pictures');
  });

  it('leaves the problem to the next run when another run changed the campaign', () => {
    const { store, campaign, get } = setUp([first], 1, 'damaged-pictures');
    const before = campaign.updateTime;
    store.put(PATH, { name: 'Changed', problem: 'damaged-pictures' });
    expect(get()).toEqual([first]);
    expect(store.data(PATH)).toEqual({ name: 'Changed', problem: 'damaged-pictures' });
    expect(campaign.updateTime).toBe(before);
  });

  it.each<JobProblem>(['no-answer', 'damaged-answer', 'free-limit', 'refused-request'])(
    'does not take "%s" for a damaged picture',
    (name) => {
      const { store, campaign } = setUp([first]);
      const fail: WatchSteps = () => {
        throw new JobError(name);
      };
      expect(() => picturesOf(store.connect(fail), campaign)).toThrow(problem(name));
      expect(store.data(PATH)).toEqual({ name: 'Spring' });
    },
  );
});
