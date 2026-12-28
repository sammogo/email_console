// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { EmptyState, ErrorMessage, PageHeading } from './parts.tsx';

afterEach(cleanup);

const messageFor = (error: unknown) => {
  render(<ErrorMessage error={error} />);
  return screen.getByRole('alert').textContent;
};

it('AC-4: explains that a free limit is used up', () => {
  expect(messageFor(fakeError('resource-exhausted', 'Quota exceeded.'))).toBe(
    "Today's free limit is used up. Please try again tomorrow. Nothing was charged.",
  );
});

it.each([
  [
    'no connection',
    fakeError('unavailable', 'Offline.'),
    'The Email Console could not be reached. Check your internet connection and try again.',
  ],
  [
    'no permission',
    fakeError('permission-denied', 'Denied.'),
    'This account is not allowed to do this. Reload the page to check its access, or sign in with another account.',
  ],
  [
    'an unknown cause',
    fakeError('internal', 'Broken.'),
    'Something went wrong. Reload the page and try again.',
  ],
])('AC-5: explains %s with a next step and no code', (_name, error, message) => {
  expect(messageFor(error)).toBe(message);
});

it('replaces only the sentence for an unknown cause', () => {
  const { rerender } = render(<ErrorMessage error={new Error('No.')} unknown="Allow pop-ups." />);
  expect(screen.getByRole('alert').textContent).toBe('Allow pop-ups.');
  rerender(<ErrorMessage error={fakeError('unavailable', 'No.')} unknown="Allow pop-ups." />);
  expect(screen.getByRole('alert').textContent).toBe(
    'The Email Console could not be reached. Check your internet connection and try again.',
  );
});

it('names the screen and the browser tab, or shows the name of the app', () => {
  const { rerender } = render(<PageHeading name="Groups" />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Groups');
  expect(document.title).toBe('Groups · Email Console');
  rerender(<PageHeading />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Email Console');
  expect(document.title).toBe('Email Console');
});

it('shows what an empty screen offers', () => {
  render(
    <EmptyState>
      <button type="button">Add a customer</button>
    </EmptyState>,
  );
  expect(screen.getByRole('button').textContent).toBe('Add a customer');
});
