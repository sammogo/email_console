/** Combines the rows of a file that have the same address, so that it belongs to one customer. */
import { cleanAddress } from './address.ts';

export interface Names {
  firstName: string;
  lastName: string;
}
export interface FileRow extends Names {
  number: number;
  email: string;
  /** The exact text in the status column. */
  status: string;
}
interface SharedAddress {
  email: string;
  /** The numbers of all rows with this address. */
  rows: number[];
  /** The exact status of each of these rows. One "Unsubscribed" among them must block the address. */
  statuses: string[];
}
export interface CombinedCustomer extends SharedAddress, Names {
  /** The owner chose that emails to this address use no name. */
  neutralGreeting?: true;
}
/** Rows with different names. Only the owner can decide between them. */
export interface Conflict extends SharedAddress {
  names: Names[];
}
/** The position of a name in the conflict, or no name at all. */
export type Choice = number | 'neutral';

export const isConflict = (combined: CombinedCustomer | Conflict): combined is Conflict =>
  'names' in combined;

/** Names with the same key differ only in capitals or spaces. */
export const nameKey = (name: string) => name.normalize('NFC').toLowerCase().replace(/\s/g, '');

const canBeSame = (one: string, other: string) =>
  one === '' || other === '' || nameKey(one) === nameKey(other);

/**
 * Fills in the missing names of a saved customer. When a name in the file contradicts hers, it can
 * belong to someone else who shares the address, so nothing is filled in then.
 */
export function fillNames(saved: Names, file: Names): Names {
  const fits =
    canBeSame(saved.firstName, file.firstName) && canBeSame(saved.lastName, file.lastName);
  return {
    firstName: saved.firstName || (fits ? file.firstName : ''),
    lastName: saved.lastName || (fits ? file.lastName : ''),
  };
}

const hasMixedCapitals = (name: string) =>
  name !== name.toUpperCase() && name !== name.toLowerCase();

/** The best spelling for each key: the first with mixed capitals, or else the first. */
function bestSpellings(names: string[]): Map<string, string> {
  const best = new Map<string, string>();
  for (const name of names) {
    const key = nameKey(name);
    const known = best.get(key);
    if (known === undefined || (!hasMixedCapitals(known) && hasMixedCapitals(name))) {
      best.set(key, name.trim());
    }
  }
  best.delete('');
  return best;
}

/** True when `name` says nothing that `other` does not say too. */
const isPartOf = (name: Names, other: Names) =>
  (name.firstName === '' || name.firstName === other.firstName) &&
  (name.lastName === '' || name.lastName === other.lastName);

function combineAddress(email: string, rows: FileRow[]): CombinedCustomer | Conflict {
  const shared = {
    email,
    rows: rows.map(({ number }) => number),
    statuses: rows.map(({ status }) => status),
  };
  const firstNames = bestSpellings(rows.map(({ firstName }) => firstName));
  const lastNames = bestSpellings(rows.map(({ lastName }) => lastName));
  if (firstNames.size <= 1 && lastNames.size <= 1) {
    const [firstName = ''] = firstNames.values();
    const [lastName = ''] = lastNames.values();
    return { ...shared, firstName, lastName };
  }
  const names = new Map<string, Names>();
  for (const row of rows) {
    const first = nameKey(row.firstName);
    const last = nameKey(row.lastName);
    names.set(`${first} ${last}`, {
      firstName: firstNames.get(first) ?? '',
      lastName: lastNames.get(last) ?? '',
    });
  }
  const all = [...names.values()];
  return {
    ...shared,
    names: all.filter((name) => !all.some((other) => other !== name && isPartOf(name, other))),
  };
}

/** Returns each address once, in the order of the file. */
export function combineRows(rows: FileRow[]): (CombinedCustomer | Conflict)[] {
  const byAddress = new Map<string, FileRow[]>();
  for (const row of rows) {
    const email = cleanAddress(row.email);
    const known = byAddress.get(email);
    if (known) known.push(row);
    else byAddress.set(email, [row]);
  }
  return [...byAddress].map(([email, sameAddress]) => combineAddress(email, sameAddress));
}

/** Applies the choices for each address. A conflict without a choice stays open. */
export function applyChoices(
  combined: (CombinedCustomer | Conflict)[],
  choices: ReadonlyMap<string, Choice>,
): { customers: CombinedCustomer[]; open: Conflict[] } {
  const customers: CombinedCustomer[] = [];
  const open: Conflict[] = [];
  for (const entry of combined) {
    if (!isConflict(entry)) {
      customers.push(entry);
      continue;
    }
    const choice = choices.get(entry.email);
    if (choice === undefined) {
      open.push(entry);
      continue;
    }
    const { names, ...shared } = entry;
    const name = choice === 'neutral' ? undefined : names[choice];
    customers.push(
      name
        ? { ...shared, ...name }
        : { ...shared, firstName: '', lastName: '', neutralGreeting: true },
    );
  }
  return { customers, open };
}
