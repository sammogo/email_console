/** Explains why a campaign was not confirmed, and what she can do next. */
import type { ReactNode } from 'react';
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
    'This campaign is already being prepared, perhaps on another device. If that stopped, it becomes a draft again after 5 minutes.',
  running: 'This campaign was already confirmed, perhaps on another device. It is sent only once.',
};

export function ConfirmOutcome({ result, id }: { result: NotConfirmed; id: string }) {
  const link = <a href={campaignAddress(id)}>Show the campaign</a>;
  switch (result.status) {
    case 'refused':
      return (
        <Alert>
          Nothing was saved or sent, because this review is out of date. Press “Refresh review”.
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
            The campaign is not confirmed, so nothing is sent. If a part of it was already saved, it
            becomes a draft again after 5 minutes. Then you can review and confirm it again.
          </p>
        </>
      );
    case 'uncertain':
      return (
        <Alert>
          The connection was lost at the last step, so the campaign may already be confirmed. Check
          its status before you do anything else. {link}
        </Alert>
      );
  }
}

const Alert = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="error">
    {children}
  </div>
);
