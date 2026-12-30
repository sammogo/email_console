// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { ShowMore } from './ShowMore.tsx';

afterEach(cleanup);

/** A list of names that has more pages until `total` names are shown. */
function Names({ total, loadPage }: { total: number; loadPage: () => Promise<string[]> }) {
  const [names, setNames] = useState(['Ana']);
  return (
    <>
      <input aria-label="Search" />
      <ul>
        {names.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ul>
      {names.length < total && (
        <ShowMore loadPage={loadPage} onMore={(more) => setNames([...names, ...more])} />
      )}
    </>
  );
}
const button = () => screen.getByRole('button', { name: 'Show more' });
const focused = () => document.activeElement;

it('EC-037 AC-7: moves the focus to the first new name when the button disappears', async () => {
  let isOffline = true;
  const loadPage = () =>
    isOffline ? Promise.reject(fakeError('unavailable')) : Promise.resolve(['Bea', 'Mia']);
  render(<Names total={3} loadPage={loadPage} />);
  await userEvent.click(button());
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(focused()).toBe(button());
  isOffline = false;
  await userEvent.click(button());
  expect(screen.queryByRole('button')).toBeNull();
  expect(focused()).toBe(screen.getByText('Bea'));
});

/** A list with a message below it, or only the message. Its next page is the last one. */
function WithMessage({ hasList, more }: { hasList: boolean; more: string[] }) {
  const [names, setNames] = useState(['Ana']);
  const [isLast, setIsLast] = useState(false);
  const onMore = (found: string[]) => {
    setNames([...names, ...found]);
    setIsLast(true);
  };
  return (
    <>
      {hasList && (
        <ul>
          {names.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )}
      <p>Some cannot be shown.</p>
      {!isLast && <ShowMore loadPage={() => Promise.resolve(more)} onMore={onMore} />}
    </>
  );
}

it('EC-037 AC-7: finds the first new name also with a message between the list and the button', async () => {
  render(<WithMessage hasList more={['Bea', 'Mia']} />);
  await userEvent.click(button());
  expect(focused()).toBe(screen.getByText('Bea'));
});

it('EC-037 AC-7: moves the focus to the list when the last page has nothing new', async () => {
  render(<WithMessage hasList more={[]} />);
  await userEvent.click(button());
  expect(screen.queryByRole('button')).toBeNull();
  expect(focused()).toBe(screen.getByRole('list'));
});

it('EC-037 AC-7: leaves the focus to the app when there is no list', async () => {
  render(<WithMessage hasList={false} more={[]} />);
  await userEvent.click(button());
  expect(screen.queryByRole('button')).toBeNull();
  expect(focused()).toBe(document.body);
});

it('EC-037 AC-7: keeps the focus on the button while there are more pages', async () => {
  render(<Names total={9} loadPage={() => Promise.resolve(['Bea'])} />);
  await userEvent.click(button());
  expect(screen.getByText('Bea')).toBeTruthy();
  expect(focused()).toBe(button());
});

it('EC-037 AC-7: does not take the focus away from something else', async () => {
  let finish = (_names: string[]) => {};
  render(<Names total={2} loadPage={() => new Promise((resolve) => (finish = resolve))} />);
  await userEvent.click(button());
  await userEvent.click(screen.getByLabelText('Search'));
  await act(async () => {
    finish(['Bea']);
    await Promise.resolve();
  });
  expect(await screen.findByText('Bea')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(focused()).toBe(screen.getByLabelText('Search'));
});
