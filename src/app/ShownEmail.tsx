/** The parts that show a finished email on any screen. */
import { useId, type ReactNode } from 'react';
import type { EmailMessage } from '../modules/sending/email-sender.ts';
import type { SendingCheck } from '../modules/sending/sending-account.ts';
import { EmailFrame } from './EmailFrame.tsx';
import { withLocalPictures } from './picture-address.ts';

export const PHONE_WIDTH = 375;
const WIDTHS = [
  { name: 'Phone', pixels: PHONE_WIDTH },
  { name: 'Computer', pixels: 600 },
];

interface WidthChoiceProps {
  /** In pixels. */
  width: number;
  onChange: (width: number) => void;
}

export function WidthChoice({ width, onChange }: WidthChoiceProps) {
  const widthName = useId();
  return (
    <fieldset>
      <legend>Show the email as on a</legend>
      {WIDTHS.map(({ name, pixels }) => (
        <label key={name} className="choice">
          <input
            type="radio"
            name={widthName}
            checked={width === pixels}
            onChange={() => onChange(pixels)}
          />
          {name}
        </label>
      ))}
    </fieldset>
  );
}

/** Who the email is from. `name` can be empty. */
export function senderLine(name: string, check: SendingCheck): string {
  if (check.status === 'none-chosen') return 'No sending account chosen';
  // An account that is not connected has no address, and a damaged entry has an empty one.
  const address = 'sender' in check ? check.sender.email : '';
  return `${name} <${address || 'unknown address'}>`.trim();
}

interface ShownEmailProps {
  email: EmailMessage;
  from: ReactNode;
  /** In pixels. */
  width: number;
}

export function ShownEmail({ email, from, width }: ShownEmailProps) {
  return (
    <>
      <dl>
        <dt>From</dt>
        <dd>{from}</dd>
        <dt>Subject</dt>
        <dd>{email.subject}</dd>
      </dl>
      <EmailFrame html={withLocalPictures(email)} width={width} />
    </>
  );
}
