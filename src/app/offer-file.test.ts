// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { offerFile } from './offer-file.ts';

const clicked: { address: string; name: string }[] = [];
const make = vi.fn<(file: Blob) => string>();
const revoke = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  clicked.length = 0;
  make.mockReset().mockReturnValue('blob:one');
  revoke.mockReset();
  // jsdom can neither make such addresses nor download.
  Object.assign(URL, { createObjectURL: make, revokeObjectURL: revoke });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push({ address: this.href, name: this.download });
  });
});
afterEach(() => vi.useRealTimers());

it('EC-034 AC-1: downloads one file with all parts in their order', () => {
  expect(offerFile('backup.json', ['{"a":', '"é"}']).address).toBe('blob:one');
  expect(clicked).toEqual([{ address: 'blob:one', name: 'backup.json' }]);
  expect(make).toHaveBeenCalledOnce();
  const file = make.mock.calls[0]![0];
  expect(file.type).toBe('application/json');
  // "é" has 2 bytes.
  expect(file.size).toBe(10);
});

it('EC-034: frees the memory a minute after it is forgotten', () => {
  const { forget } = offerFile('backup.json', ['{}']);
  vi.advanceTimersByTime(600_000);
  expect(revoke).not.toHaveBeenCalled();
  forget();
  vi.advanceTimersByTime(59_999);
  expect(revoke).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:one');
});
