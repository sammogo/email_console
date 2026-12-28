/** Recognizes the columns of a customer file by their headings. */
import type { TypedCustomer } from './customers.ts';

export type ColumnName = keyof TypedCustomer | 'status';
/** The position of each column in the file, or undefined when the file does not have it. */
export type Columns = Record<ColumnName, number | undefined>;

/** In lower-case letters, without spaces, digits and punctuation. */
const KNOWN_HEADINGS: Record<ColumnName, string[]> = {
  email: ['email', 'emailaddress', 'mail'],
  firstName: ['firstname', 'givenname', 'forename'],
  lastName: ['lastname', 'surname', 'familyname'],
  status: [
    'status',
    'emailstatus',
    'emailsubscriptionstatus',
    'subscriptionstatus',
    'subscriberstatus',
  ],
};

/** When several headings fit, it takes the first. */
export function chooseColumns(headings: string[]): Columns {
  const simple = headings.map((heading) => heading.toLowerCase().replace(/[^\p{L}]/gu, ''));
  const find = (name: ColumnName) => {
    const index = simple.findIndex((heading) => KNOWN_HEADINGS[name].includes(heading));
    return index === -1 ? undefined : index;
  };
  return {
    email: find('email'),
    firstName: find('firstName'),
    lastName: find('lastName'),
    status: find('status'),
  };
}
