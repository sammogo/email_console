/**
 * Asks the cloud job for a test email. It goes only to the owner who asked, and the database rules
 * refuse every other address. After that, only the cloud job can change the test.
 */
import type { BusinessDetails, BusinessServices } from '../campaigns/business-details.ts';
import type { Customer } from '../contacts/customers.ts';
import { cleanAddress, type Sha256 } from '../suppression/address.ts';
import { TEST_CODE } from '../suppression/link-code.ts';
import { cleanDescription, type TemplatePicture } from '../templates/pictures.ts';
import {
  checkTemplate,
  clean,
  type TemplateContent,
  type TemplateProblem,
} from '../templates/templates.ts';
import { toHex } from '../../shared/hex.ts';
import { buildEmail, type EmailProblem } from './build-email.ts';
import { loadSendingAccounts, type SenderServices, type SendingCheck } from './sending-account.ts';
import type { TestStatus } from './test-status.ts';

/** What is saved. It never holds the link code of a customer. */
export interface NewTestEmail {
  /** The approved address in lower-case letters. */
  to: string;
  template: Omit<TemplateContent, 'name'>;
  details: BusinessDetails;
  /** Empty when the customer is made up. */
  customerId: string;
  firstName: string;
  lastName: string;
  neutralGreeting?: true;
  /** The cloud job sends nothing when some are missing. */
  pictureCount: number;
  status: 'waiting';
  attempts: 0;
  /** The cloud job finds the test by this, and sets it to false when nothing is left to do. */
  needsJob: true;
}

export interface TestEmailStore {
  /**
   * Saves a test with its pictures in one step, and returns its ID. While a test with the same
   * content has no final status, nothing is saved and the ID is that of the open one, also when two
   * devices ask at the same moment.
   */
  request(contentId: string, test: NewTestEmail, pictures: TemplatePicture[]): Promise<string>;
  /** Reads only when something changes. Call the returned function to stop. */
  watch(
    id: string,
    onStatus: (status: TestStatus) => void,
    onError: (error: unknown) => void,
  ): () => void;
}

export interface TestEmailServices extends BusinessServices, SenderServices {
  testEmails: TestEmailStore;
  sha256: Sha256;
  siteAddress: string;
}

export type PreviewedCustomer = Pick<Customer, 'firstName' | 'lastName' | 'neutralGreeting'> &
  Partial<Pick<Customer, 'id'>>;

export interface TestRequest {
  /** The address of the signed-in owner. */
  account: string;
  /** Can be unsaved, but it must be good enough to be saved. */
  template: Omit<TemplateContent, 'name'>;
  pictures: TemplatePicture[];
  /** The made-up one has no ID. */
  customer: PreviewedCustomer;
}

export type RequestTestResult =
  /** `sending` can still say that the chosen account does not respond. */
  | { status: 'requested'; id: string; sending: SendingCheck }
  /** Nothing was saved. At least one of the causes is there. */
  | {
      status: 'refused';
      templateProblems: TemplateProblem[];
      emailProblems: EmailProblem[];
      sending: SendingCheck;
    };

/** Only a sending account that does not respond can come back by itself. */
export const canWaitFor = ({ status }: SendingCheck): boolean =>
  status === 'ready' || status === 'not-responding';

/** Reads the business details and the sending account again, because the preview can be old. */
export async function requestTest(
  services: TestEmailServices,
  { account, template: typed, pictures: chosen, customer }: TestRequest,
): Promise<RequestTestResult> {
  const { business, testEmails, sha256, siteAddress } = services;
  const [details, { check: sending }] = await Promise.all([
    business.get(),
    loadSendingAccounts(services),
  ]);
  const to = cleanAddress(account);
  // A test needs no name, but the check wants one.
  const { name: _name, ...template } = clean({ ...typed, name: 'Test' });
  const pictures = chosen.map((one) => ({ ...one, alt: cleanDescription(one.alt) }));
  const { firstName, lastName, id: customerId = '' } = customer;
  const names = {
    firstName,
    lastName,
    ...(customer.neutralGreeting && { neutralGreeting: true as const }),
  };

  const templateProblems = checkTemplate({ ...template, name: 'Test' });
  const built = buildEmail({
    ...{ template, pictures, details, siteAddress },
    customer: { ...names, email: to, linkCode: TEST_CODE },
  });
  const emailProblems = built.status === 'refused' ? built.problems : [];
  if (templateProblems.length + emailProblems.length > 0 || !canWaitFor(sending)) {
    return {
      status: 'refused',
      templateProblems,
      // Otherwise the owner would read the same cause twice.
      emailProblems: emailProblems.filter(
        ({ kind }) => !templateProblems.length || !IN_TEMPLATE.includes(kind),
      ),
      sending,
    };
  }

  const test: NewTestEmail = {
    ...{ to, template, details, customerId, ...names },
    ...{ pictureCount: pictures.length, status: 'waiting', attempts: 0, needsJob: true },
  };
  const shown = pictures.map((one) => ({ ...one, data: toHex(one.data) }));
  const id = await testEmails.request(await sha256(JSON.stringify([test, shown])), test, pictures);
  return { status: 'requested', id, sending };
}

const IN_TEMPLATE: EmailProblem['kind'][] = ['empty', 'invalid-button-address'];
