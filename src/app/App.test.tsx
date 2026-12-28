// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeAccess } from '../adapters/fakes/fake-access.ts';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { App } from './App.tsx';

const OWNER = 'owner@example.com';
const STRANGER = 'stranger@example.com';
const SIGN_IN_FAILED =
  'Signing in did not work. Check your internet connection, allow pop-ups for this page and try again.';
const CONNECTION_FAILED =
  'The Email Console could not be reached. Check your internet connection and try again.';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const open = (access: FakeAccess) => {
  const connect = () => Promise.resolve(fakeServices(access));
  render(<App connect={connect} />);
};
const press = async (name: string) => userEvent.click(await screen.findByRole('button', { name }));
const buttons = () => screen.getAllByRole('button').map(({ textContent }) => textContent);
const signInAs = async (address: string) => {
  await userEvent.type(await screen.findByLabelText('Email address'), address);
  await press('Sign in for testing');
};

describe('signing in', () => {
  it('AC-4: opens the panel for an approved account and signs out again', async () => {
    open(new FakeAccess([OWNER]));
    await signInAs('Owner@Example.com');
    expect(await screen.findByText(`Signed in as ${OWNER}`)).toBeTruthy();
    expect(screen.queryByLabelText('Email address')).toBeNull();

    await press('Sign out');
    expect(await screen.findByLabelText('Email address')).toBeTruthy();
    expect(screen.queryByText(`Signed in as ${OWNER}`)).toBeNull();
  });

  it('AC-5: shows no panel to another account, which can switch accounts', async () => {
    open(new FakeAccess([OWNER]));
    await signInAs(STRANGER);
    expect(await screen.findByText('This account does not have access')).toBeTruthy();
    expect(screen.queryByText(`Signed in as ${STRANGER}`)).toBeNull();
    expect(buttons()).toEqual(['Use another account']);

    await press('Use another account');
    await signInAs(OWNER);
    expect(await screen.findByText(`Signed in as ${OWNER}`)).toBeTruthy();
  });

  it('AC-6: offers only Google on the hosted site', async () => {
    vi.stubEnv('DEV', false);
    const access = new FakeAccess([OWNER]);
    const signIn = vi.spyOn(access, 'signIn');
    open(access);
    expect(await screen.findByRole('button', { name: 'Sign in with Google' })).toBeTruthy();
    expect(buttons()).toEqual(['Sign in with Google']);
    expect(screen.queryByRole('textbox')).toBeNull();

    await press('Sign in with Google');
    expect(signIn.mock.calls).toEqual([[]]);
  });

  it('AC-7: offers only the test sign-in on the local site', async () => {
    open(new FakeAccess([OWNER]));
    expect(await screen.findByLabelText('Email address')).toBeTruthy();
    expect(buttons()).toEqual(['Sign in for testing']);
  });

  it('stays on the sign-in page without an error when the owner closes the window', async () => {
    vi.stubEnv('DEV', false);
    const access = new FakeAccess([OWNER]);
    vi.spyOn(access, 'signIn').mockResolvedValue();
    open(access);
    await press('Sign in with Google');
    expect(buttons()).toEqual(['Sign in with Google']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains a failed sign-in, and forgets it at the next try', async () => {
    const access = new FakeAccess([OWNER]);
    const signIn = vi.spyOn(access, 'signIn').mockRejectedValue(new Error('Window blocked.'));
    open(access);
    await signInAs(OWNER);
    expect((await screen.findByRole('alert')).textContent).toBe(SIGN_IN_FAILED);

    signIn.mockResolvedValue();
    await press('Sign in for testing');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('EC-003 AC-5: explains a lost connection while signing in', async () => {
    const access = new FakeAccess([OWNER]);
    access.offline = true;
    open(access);
    await signInAs(OWNER);
    expect((await screen.findByRole('alert')).textContent).toBe(CONNECTION_FAILED);
  });
});

it('EC-003 AC-6: an address in an error reaches neither the screen nor the console', async () => {
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const consoles = levels.map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  const access = new FakeAccess([OWNER]);
  await access.signIn(OWNER);
  vi.spyOn(access, 'isApproved').mockRejectedValue(new Error('Cannot read ana@example.com'));
  open(access);
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Something went wrong. Reload the page and try again.',
  );
  expect(document.body.textContent).not.toContain('ana@example.com');
  expect(consoles.flatMap((spy) => spy.mock.calls)).toEqual([]);
});

describe('without a connection', () => {
  it('shows no panel until the approval could be checked', async () => {
    const access = new FakeAccess([OWNER]);
    await access.signIn(OWNER);
    access.offline = true;
    open(access);
    expect((await screen.findByRole('alert')).textContent).toBe(CONNECTION_FAILED);
    expect(buttons()).toEqual(['Try again']);

    access.offline = false;
    await press('Try again');
    expect(await screen.findByText(`Signed in as ${OWNER}`)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('can try again to start', async () => {
    const connect = vi
      .fn()
      .mockRejectedValueOnce(fakeError('unavailable'))
      .mockResolvedValue(fakeServices());
    render(<App connect={connect} />);
    expect((await screen.findByRole('alert')).textContent).toBe(CONNECTION_FAILED);
    await press('Try again');
    expect(await screen.findByLabelText('Email address')).toBeTruthy();
    expect(connect).toHaveBeenCalledTimes(2);
  });
});

describe('while waiting', () => {
  it('shows the name of the app and that it is loading', () => {
    render(<App connect={() => new Promise(() => {})} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Email Console');
    expect(screen.getByRole('status').textContent).toBe('Loading…');
  });

  it('does not show the sign-in page before the account is known', async () => {
    const access = new FakeAccess([OWNER]);
    const onAccount = vi.spyOn(access, 'onAccount').mockReturnValue(() => {});
    open(access);
    await vi.waitFor(() => expect(onAccount).toHaveBeenCalledOnce());
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('does not show the panel before the approval is known', async () => {
    const access = new FakeAccess([OWNER]);
    await access.signIn(OWNER);
    const isApproved = vi.spyOn(access, 'isApproved').mockReturnValue(new Promise(() => {}));
    open(access);
    await vi.waitFor(() => expect(isApproved).toHaveBeenCalledExactlyOnceWith(OWNER));
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
