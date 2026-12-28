import { useSyncExternalStore } from 'react';
import type { Access } from '../modules/access/access.ts';
import { EmptyState, PageHeading } from './parts.tsx';
import { SignOutButton } from './SignOutButton.tsx';

const HOME = '#/';
const SCREENS = [
  { address: HOME, name: 'Home' },
  { address: '#/customers', name: 'Customers' },
  { address: '#/groups', name: 'Groups' },
  { address: '#/templates', name: 'Templates' },
  { address: '#/campaigns', name: 'Campaigns' },
  { address: '#/settings', name: 'Settings' },
];

const watchAddress = (changed: () => void) => {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
};
const readAddress = () => window.location.hash || HOME;

/**
 * The menu and the open screen. The part of the web address after "#" names the screen, so that
 * reloading and the Back button work without any settings on the server.
 */
export function Panel({ address: account, access }: { address: string; access: Access }) {
  const address = useSyncExternalStore(watchAddress, readAddress);
  const screen = SCREENS.find((candidate) => candidate.address === address);
  return (
    <>
      <header>
        <nav aria-label="Menu">
          {SCREENS.map(({ address: link, name }) => (
            <a key={link} href={link} aria-current={link === address ? 'page' : undefined}>
              {name}
            </a>
          ))}
        </nav>
        <p>Signed in as {account}</p>
        <SignOutButton access={access} label="Sign out" />
      </header>
      <main>
        {screen ? (
          <>
            <PageHeading name={screen.name} />
            <EmptyState>Coming soon</EmptyState>
          </>
        ) : (
          <>
            <PageHeading name="Page not found" />
            <p>There is no page at this address.</p>
            <a href={HOME}>Back to Home</a>
          </>
        )}
      </main>
    </>
  );
}
