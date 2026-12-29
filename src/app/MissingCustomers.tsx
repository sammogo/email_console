import { customerCount } from './customer-pages.ts';

/** Says that customers who were selected by hand are no longer there. */
export function MissingCustomers({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p>
      {customerCount(count)} that you selected {count === 1 ? 'was' : 'were'} deleted or got another
      email address, and will not receive this campaign. To include somebody with a new address,
      select her again.
    </p>
  );
}
