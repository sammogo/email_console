// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { App } from './App.tsx';

it('shows the placeholder page', () => {
  render(<App />);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Email Console');
  expect(screen.getByText('Setup is complete. Features are coming soon.')).toBeTruthy();
});
