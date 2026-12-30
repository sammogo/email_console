import { useCallback, useState } from 'react';
import type { ConfirmedCampaign, StatusStore } from '../modules/campaigns/campaigns.ts';
import type { FrozenEmail } from '../modules/sending/job-campaign.ts';
import { EXAMPLE_CUSTOMER, previewEmail } from '../modules/sending/preview-email.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { PHONE_WIDTH, ShownEmail, WidthChoice } from './ShownEmail.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

/** Only for the unsubscribe link, which does nothing on a screen. */
const ANY_SITE = 'https://example.com';

interface Props {
  store: StatusStore;
  campaign: ConfirmedCampaign;
}

/** Shows the campaign's own copy of the email. Its template can be changed or deleted by now. */
export function SentEmail({ store, campaign: { id, email } }: Props) {
  return (
    <section aria-label="Email of this campaign">
      <h3>Email</h3>
      {!email ? (
        <p className="error">
          The email cannot be shown, because its saved copy is damaged. Ask the person who set up
          this tool for help.
        </p>
      ) : email.pictureCount === 0 ? (
        <CopiedEmail email={email} pictures={[]} />
      ) : (
        <EmailWithPictures store={store} id={id} email={email} />
      )}
    </section>
  );
}

interface EmailWithPicturesProps {
  store: StatusStore;
  /** The ID of the campaign. */
  id: string;
  email: FrozenEmail;
}

function EmailWithPictures({ store, id, email }: EmailWithPicturesProps) {
  const { pictureCount } = email;
  const { outcome, retry } = useTask(
    useCallback(() => store.getPictures(id, pictureCount), [store, id, pictureCount]),
  );
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <CopiedEmail email={email} pictures={outcome.value} />;
}

interface CopiedEmailProps {
  email: FrozenEmail;
  pictures: (TemplatePicture | undefined)[];
}

function CopiedEmail({ email: { template, details }, pictures }: CopiedEmailProps) {
  const [width, setWidth] = useState(PHONE_WIDTH);
  const { email, problems } = previewEmail({
    ...{ template, details, pictures, siteAddress: ANY_SITE },
    // Reading a recipient would only change the name.
    customer: EXAMPLE_CUSTOMER,
  });
  return (
    <>
      <p>Shown for the example customer Ana Example. Each customer has her own name in it.</p>
      {problems.length > 0 && (
        <p className="error">
          A part of the saved email is missing or damaged, so this is not the whole email. Words in
          square brackets can stand for what is missing.
        </p>
      )}
      <WidthChoice width={width} onChange={setWidth} />
      <ShownEmail email={email} from={email.senderName} width={width} />
    </>
  );
}
