// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { UnsubscribePage } from './UnsubscribePage.tsx';

it('shows the placeholder page', () => {
  render(<UnsubscribePage />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Unsubscribe');
  expect(screen.getByText('This page is not ready yet.')).toBeTruthy();
});
