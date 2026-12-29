/** Explains why a campaign was not confirmed, and what she can do next. */
import type { ReactNode } from 'react';
import { problemOf } from '../adapters/firebase-problem.ts';
import type { Campaign } from '../modules/campaigns/campaigns.ts';
import type { ConfirmResult, ReviewChange } from '../modules/campaigns/confirm.ts';
import { campaignAddress } from './campaign-template-address.ts';
import { ErrorMessage } from './parts.tsx';

export type NotConfirmed = Exclude<ConfirmResult, { status: 'confirmed' }>;

const CHANGES: Record<ReviewChange, string> = {
  campaign: 'The campaign itself',
  template: 'The template',
  details: 'The business details',
  recipients: 'The recipients',
  'sending-account': 'The sending account',
  blocked: 'Something else that stops the campaign',
};
const ELSEWHERE: Record<Campaign['status'], string> = {
  draft:
    'Nothing was sent. Preparing the campaign was interrupted for too long, so it is a draft again. Press “Refresh review”.',
  preparing:
    'This campaign is already being prepared, perhaps on another device. If that stopped, it becomes a draft again after 5 minutes, or tomorrow if today’s free limit is used up.',
  running: 'This campaign was already confirmed, perhaps on another device. It is sent only once.',
  paused: 'This campaign was already confirmed, perhaps on another device, and is paused.',
  cancelled: 'This campaign was already confirmed, perhaps on another device, and then cancelled.',
  finished: 'This campaign was already confirmed, perhaps on another device, and is finished.',
};

export function ConfirmOutcome({ result, id }: { result: NotConfirmed; id: string }) {
  const link = <a href={campaignAddress(id)}>Show the campaign</a>;
  switch (result.status) {
    case 'refused':
      return (
        <Alert>
          This was not possible, because this review is out of date. Press “Refresh review”.
        </Alert>
      );
    case 'changed':
      return (
        <Alert>
          Nothing was saved or sent, because this changed after your review:
          <ul>
            {result.changes.map((change) => (
              <li key={change}>{CHANGES[change]}</li>
            ))}
          </ul>
          Press “Refresh review” to see the campaign as it is now.
        </Alert>
      );
    case 'elsewhere':
      if (!result.campaign) {
        return (
          <Alert>Nothing was sent, because this campaign was deleted on another device.</Alert>
        );
      }
      return (
        <Alert>
          {ELSEWHERE[result.campaign.status]} {result.campaign.status !== 'draft' && link}
        </Alert>
      );
    case 'stopped':
      return (
        <>
          <ErrorMessage error={result.error} />
          <p>
            <Stopped at={result.at} isLimit={isLimit(result.error)} link={link} />
          </p>
        </>
      );
    case 'uncertain':
      return (
        <Alert>
          {isLimit(result.error) && "Today's free limit is used up. "}The status of this campaign
          could not be read, so it may already be confirmed. Check its status before you do anything
          else. {link}
        </Alert>
      );
  }
}

const isLimit = (error: unknown) => problemOf(error) === 'free-limit';

interface StoppedProps {
  at: Extract<ConfirmResult, { status: 'stopped' }>['at'];
  /** Then nothing can be saved today, so the campaign cannot become a draft again before. */
  isLimit: boolean;
  link: ReactNode;
}

function Stopped({ at, isLimit, link }: StoppedProps) {
  const when = isLimit ? 'tomorrow' : 'after 5 minutes';
  switch (at) {
    case 'draft':
      return `Nothing was sent, and the campaign is still a draft. You can confirm it again${isLimit ? ' tomorrow' : ''}.`;
    case 'preparing':
      return `Nothing is sent. The campaign becomes a draft again ${when}. Then you can review and confirm it again.`;
    case 'last-step':
      return (
        <>
          The campaign was not confirmed yet when this page checked, but the last step can still
          arrive late. Check its status before you do anything else. {link} If it is still being
          prepared, it becomes a draft again {when}.
        </>
      );
  }
}

const Alert = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="error">
    {children}
  </div>
);
