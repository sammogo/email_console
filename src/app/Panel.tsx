import { useEffect, useRef } from 'react';
import type { Services } from '../adapters/connect.ts';
import { STARTER_TEMPLATES } from '../modules/templates/starter-templates.ts';
import { AskBeforeLeaving } from './AskBeforeLeaving.tsx';
import { campaignTemplateAt } from './campaign-template-address.ts';
import { EditCampaignPage, NewCampaignPage } from './CampaignPage.tsx';
import { CampaignsPage } from './CampaignsPage.tsx';
import { CampaignTemplatePage } from './CampaignTemplatePage.tsx';
import { CustomerPage } from './CustomerPage.tsx';
import { CustomersPage } from './CustomersPage.tsx';
import { EditCustomerPage } from './EditCustomerPage.tsx';
import { EXAMPLES, ExamplesPage } from './ExamplesPage.tsx';
import { GroupPage } from './GroupPage.tsx';
import { GroupsPage } from './GroupsPage.tsx';
import { HistoryPage } from './HistoryPage.tsx';
import { HomePage } from './HomePage.tsx';
import { ImportPage } from './ImportPage.tsx';
import { HOME, useAddress } from './leaving.ts';
import { PageHeading } from './parts.tsx';
import { ReviewPage } from './ReviewPage.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { SignOutButton } from './SignOutButton.tsx';
import { EditTemplatePage, NewTemplatePage } from './TemplatePage.tsx';
import { TemplatesPage } from './TemplatesPage.tsx';

const CUSTOMERS = '#/customers';
const IMPORT = '#/customers/import';
const GROUPS = '#/groups';
const TEMPLATES = '#/templates';
const NEW_TEMPLATE = '#/templates/new';
const CAMPAIGNS = '#/campaigns';
const NEW_CAMPAIGN = '#/campaigns/new';
const HISTORY = '#/campaigns/history';
const SETTINGS = '#/settings';
const ONE_CUSTOMER = /^#\/customers\/([0-9a-f]{64})(\/edit)?$/;
const ONE_GROUP = /^#\/groups\/([0-9a-f]{32})$/;
const ONE_TEMPLATE = /^#\/templates\/([0-9a-f]{32})$/;
const ONE_CAMPAIGN = /^#\/campaigns\/([0-9a-f]{32})(\/review)?$/;
const SCREENS = [
  { address: HOME, name: 'Home' },
  { address: CUSTOMERS, name: 'Customers' },
  { address: GROUPS, name: 'Groups' },
  { address: TEMPLATES, name: 'Templates' },
  { address: CAMPAIGNS, name: 'Campaigns' },
  { address: SETTINGS, name: 'Settings' },
];

/** The menu item that a screen belongs to. */
function menuItemOf(address: string): string {
  if (address === IMPORT || ONE_CUSTOMER.test(address)) return CUSTOMERS;
  if (ONE_GROUP.test(address)) return GROUPS;
  if (address === NEW_TEMPLATE || ONE_TEMPLATE.test(address)) return TEMPLATES;
  if (address === NEW_CAMPAIGN || ONE_CAMPAIGN.test(address)) return CAMPAIGNS;
  if (address === HISTORY || campaignTemplateAt(address)) return CAMPAIGNS;
  if (address === EXAMPLES || exampleAt(address)) return TEMPLATES;
  return address;
}

const exampleAt = (address: string) =>
  STARTER_TEMPLATES.find(({ id }) => address === `${EXAMPLES}/${id}`);

/**
 * A link or button that opens another screen can disappear with its own screen. The keyboard focus
 * then goes to the new heading, so that it stays visible and the Tab key continues from there.
 */
function useFocusOnNewScreen(address: string) {
  const main = useRef<HTMLElement>(null);
  const shown = useRef(address);
  useEffect(() => {
    if (shown.current === address) return;
    shown.current = address;
    if (document.activeElement === document.body) main.current!.querySelector('h1')!.focus();
  }, [address]);
  return main;
}

/**
 * The menu and the open screen. The part of the web address after "#" names the screen, so that
 * reloading and the Back button work without any settings on the server.
 */
export function Panel({ address: account, services }: { address: string; services: Services }) {
  const address = useAddress();
  const [, customerId, edit] = ONE_CUSTOMER.exec(address) ?? [];
  const groupId = ONE_GROUP.exec(address)?.[1];
  const templateId = ONE_TEMPLATE.exec(address)?.[1];
  const [, campaignId, review] = ONE_CAMPAIGN.exec(address) ?? [];
  const campaignTemplate = campaignTemplateAt(address);
  const menuAddress = menuItemOf(address);
  const main = useFocusOnNewScreen(address);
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
      <main ref={main}>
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
        ) : templateId ? (
          <>
            <PageHeading name="Edit template" />
            <EditTemplatePage
              key={templateId}
              services={services}
              account={account}
              id={templateId}
            />
          </>
        ) : campaignId && review ? (
          <>
            <PageHeading name="Review campaign" />
            <ReviewPage key={campaignId} services={services} account={account} id={campaignId} />
          </>
        ) : campaignId ? (
          <EditCampaignPage
            key={campaignId}
            services={services}
            account={account}
            id={campaignId}
          />
        ) : campaignTemplate ? (
          <>
            <PageHeading name="New template" />
            <CampaignTemplatePage
              key={campaignTemplate.campaignId}
              services={services}
              account={account}
              {...campaignTemplate}
            />
          </>
        ) : (
          <MenuScreen address={address} account={account} services={services} />
        )}
      </main>
      <AskBeforeLeaving />
    </>
  );
}

interface MenuScreenProps {
  address: string;
  account: string;
  services: Services;
}

function MenuScreen({ address, account, services }: MenuScreenProps) {
  if (address === IMPORT) {
    return (
      <>
        <PageHeading name="Check a customer file" />
        <ImportPage services={services} />
      </>
    );
  }
  if (address === EXAMPLES) {
    return (
      <>
        <PageHeading name="Start from an example" />
        <ExamplesPage />
      </>
    );
  }
  const example = exampleAt(address);
  if (address === NEW_TEMPLATE || example) {
    return (
      <>
        <PageHeading name="New template" />
        <NewTemplatePage
          key={address}
          services={services}
          account={account}
          start={example?.content}
        />
      </>
    );
  }
  if (address === NEW_CAMPAIGN) {
    return (
      <>
        <PageHeading name="New campaign" />
        <NewCampaignPage services={services} account={account} />
      </>
    );
  }
  if (address === HISTORY) {
    return (
      <>
        <PageHeading name="Campaign history" />
        <HistoryPage services={services} />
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
      ) : address === TEMPLATES ? (
        <TemplatesPage services={services} />
      ) : address === CAMPAIGNS ? (
        <CampaignsPage services={services} />
      ) : address === SETTINGS ? (
        <SettingsPage services={services} />
      ) : (
        <HomePage services={services} />
      )}
    </>
  );
}
