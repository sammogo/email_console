import { useSyncExternalStore } from 'react';
import type { Services } from '../adapters/connect.ts';
import { CustomerPage } from './CustomerPage.tsx';
import { CustomersPage } from './CustomersPage.tsx';
import { EditCustomerPage } from './EditCustomerPage.tsx';
import { GroupPage } from './GroupPage.tsx';
import { GroupsPage } from './GroupsPage.tsx';
import { ImportPage } from './ImportPage.tsx';
import { EmptyState, PageHeading } from './parts.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { SignOutButton } from './SignOutButton.tsx';

const HOME = '#/';
const CUSTOMERS = '#/customers';
const IMPORT = '#/customers/import';
const GROUPS = '#/groups';
const SETTINGS = '#/settings';
const ONE_CUSTOMER = /^#\/customers\/([0-9a-f]{64})(\/edit)?$/;
const ONE_GROUP = /^#\/groups\/([0-9a-f]{32})$/;
const SCREENS = [
  { address: HOME, name: 'Home' },
  { address: CUSTOMERS, name: 'Customers' },
  { address: GROUPS, name: 'Groups' },
  { address: '#/templates', name: 'Templates' },
  { address: '#/campaigns', name: 'Campaigns' },
  { address: SETTINGS, name: 'Settings' },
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
export function Panel({ address: account, services }: { address: string; services: Services }) {
  const address = useSyncExternalStore(watchAddress, readAddress);
  const [, customerId, edit] = ONE_CUSTOMER.exec(address) ?? [];
  const groupId = ONE_GROUP.exec(address)?.[1];
  const isCustomers = customerId || address === IMPORT;
  const menuAddress = isCustomers ? CUSTOMERS : groupId ? GROUPS : address;
  return (
    <>
      <header>
        <nav aria-label="Menu">
          {SCREENS.map(({ address: link, name }) => (
            <a key={link} href={link} aria-current={link === menuAddress ? 'page' : undefined}>
              {name}
            </a>
          ))}
        </nav>
        <p>Signed in as {account}</p>
        <SignOutButton access={services.access} label="Sign out" />
      </header>
      <main>
        {customerId ? (
          <>
            <PageHeading name={edit ? 'Edit customer' : 'Customer'} />
            {edit ? (
              <EditCustomerPage key={customerId} services={services} id={customerId} />
            ) : (
              <CustomerPage key={customerId} services={services} id={customerId} />
            )}
          </>
        ) : groupId ? (
          <>
            <PageHeading name="Group" />
            <GroupPage key={groupId} services={services} id={groupId} />
          </>
        ) : (
          <MenuScreen address={address} services={services} />
        )}
      </main>
    </>
  );
}

function MenuScreen({ address, services }: { address: string; services: Services }) {
  if (address === IMPORT) {
    return (
      <>
        <PageHeading name="Check a customer file" />
        <ImportPage services={services} />
      </>
    );
  }
  const screen = SCREENS.find((candidate) => candidate.address === address);
  if (!screen) {
    return (
      <>
        <PageHeading name="Page not found" />
        <p>There is no page at this address.</p>
        <a href={HOME}>Back to Home</a>
      </>
    );
  }
  return (
    <>
      <PageHeading name={screen.name} />
      {address === CUSTOMERS ? (
        <CustomersPage services={services} />
      ) : address === GROUPS ? (
        <GroupsPage services={services} />
      ) : address === SETTINGS ? (
        <SettingsPage services={services} />
      ) : (
        <EmptyState>Coming soon</EmptyState>
      )}
    </>
  );
}
