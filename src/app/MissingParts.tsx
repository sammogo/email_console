import type { MissingPart } from '../modules/campaigns/business-details.ts';

const PARTS: Record<MissingPart, string> = {
  name: 'Business name',
  address: 'Mailing address',
  contact: 'Contact email address or phone number',
};

/** Names the business details that are missing. */
export function MissingParts({ missing }: { missing: MissingPart[] }) {
  return (
    <ul>
      {missing.map((part) => (
        <li key={part}>{PARTS[part]}</li>
      ))}
    </ul>
  );
}
