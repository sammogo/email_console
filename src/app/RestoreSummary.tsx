/** Shows what a restore will change, and what the owner must know before she confirms it. */
import {
  WRITES_PER_DAY,
  type RestoreSummary,
  type SummaryKind,
  type Tally,
} from '../modules/backup/restore-summary.ts';

const KINDS: Record<SummaryKind, string> = {
  customers: 'Customers',
  groups: 'Groups',
  templates: 'Templates',
  pictures: 'Pictures',
  settings: 'Settings',
  blocks: 'Do-not-send list',
  campaigns: 'Campaigns',
  recipients: 'Recipients of campaigns',
  links: 'Unsubscribe links',
  moved: 'Earlier addresses of customers',
  erasures: 'Notes about deleted customers',
};

const number = (value: number) => value.toLocaleString('en-US');
const tallyText = ({ add, change, same }: Tally) =>
  `${number(add)} to add, ${number(change)} to change, ${number(same)} stay as they are`;

export function ShownSummary({ summary }: { summary: RestoreSummary }) {
  const { madeAt, tallies, writes, leftOut } = summary;
  const madeOn = madeAt.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' });
  return (
    <section aria-label="What will change">
      <h3>What will change</h3>
      <p>This backup was made on {madeOn}.</p>
      <ul className="list" aria-label="Records in the backup">
        {(Object.keys(KINDS) as SummaryKind[]).map((kind) => (
          <li key={kind}>
            {KINDS[kind]}: {tallyText(tallies[kind])}
          </li>
        ))}
      </ul>
      {writes === 0 ? (
        <p role="status">
          Everything {leftOut > 0 && 'else '}in this backup is already here. There is nothing to
          restore.
        </p>
      ) : (
        <Introduction summary={summary} madeOn={madeOn} />
      )}
      <Notes summary={summary} />
    </section>
  );
}

/** What is true for every restore, and what can happen when data was lost. */
function Introduction({ summary, madeOn }: { summary: RestoreSummary; madeOn: string }) {
  const { current, canPause } = summary;
  const isPossiblyLost = current !== 'newer';
  return (
    <>
      <p>
        Names, groups, business details, and templates with their pictures from the backup replace
        the ones you have now. Nothing else is deleted, and what you added after the backup stays.
        Groups, templates and drafts that you deleted after the backup come back. A deleted customer
        does not come back when the Email Console knows that you deleted her.
      </p>
      <p>
        Everybody who unsubscribed or bounced, in the backup or in your data now, is blocked
        afterwards. Campaigns that still exist do not change, and no campaign is sent again by
        itself.
      </p>
      {isPossiblyLost && (
        <p className="warning">
          {current === 'empty'
            ? 'There are no customers here now.'
            : 'There is nobody here now whom this backup does not know.'}{' '}
          If your data was lost, the Email Console cannot know who unsubscribed after {madeOn}. They
          could get emails again. If you remember somebody, mark her as unsubscribed before you send
          anything. It also cannot know which customers you deleted after that. Look for them in
          your customers after the restore, and delete them again.
        </p>
      )}
      {canPause && (
        <p>
          If your data was lost, sending can pause once for up to 24 hours after this restore. This
          is normal.
        </p>
      )}
    </>
  );
}

/** Only what concerns this backup. Some of it is also true when there is nothing to restore. */
function Notes({ summary }: { summary: RestoreSummary }) {
  const { leftOut, writes, renamedGroups, keptGroups, keptLimit, twice } = summary;
  const { drafts, cancelled, withoutRecipients, withoutPictures } = summary;
  return (
    <>
      {leftOut > 0 && (
        <p>
          {leftOut === 1
            ? '1 deleted customer is left out'
            : `${number(leftOut)} deleted customers are left out`}
          . If you deleted somebody by mistake, add her again by hand.
        </p>
      )}
      {twice > 0 && (
        <p className="warning">
          Customers who will be there twice, because their address changed at some time:{' '}
          {number(twice)}. Do not delete the old address for now, because that would also remove the
          customer from your earlier campaigns.
        </p>
      )}
      {writes > WRITES_PER_DAY && (
        <p className="warning">
          This restore must save {number(writes)} records, but the free limit is{' '}
          {number(WRITES_PER_DAY)} a day. So it stops when the limit is reached, and nothing is
          charged. Choose the same file again the next day to continue. It takes at least{' '}
          {number(Math.ceil(writes / WRITES_PER_DAY))} days.
        </p>
      )}
      {keptLimit !== undefined && (
        <p>
          The daily limit in the backup is higher. It will be {number(keptLimit)}, because a restore
          never raises it. You can change it yourself in “Daily limit”.
        </p>
      )}
      {renamedGroups.length > 0 && (
        <NameList
          label="Groups with a new name"
          names={renamedGroups.map(({ name, newName }) => `“${name}” comes back as “${newName}”`)}
        >
          Two groups cannot have the same name, so these groups get a new one:
        </NameList>
      )}
      {keptGroups.length > 0 && (
        <NameList label="Groups that keep their name" names={keptGroups}>
          These groups keep the name they have now, because another group uses the one in the
          backup:
        </NameList>
      )}
      {drafts.length > 0 && (
        <NameList label="Drafts" names={drafts} isWarning>
          These campaigns come back as drafts. If you sent one of them after the backup was made,
          delete that draft. Otherwise your customers could get it twice.
        </NameList>
      )}
      {cancelled.length > 0 && (
        <NameList label="Cancelled campaigns" names={cancelled}>
          These campaigns come back as cancelled, so nothing more of them is sent. The Email Console
          does not know what was sent after the backup was made.
        </NameList>
      )}
      {withoutRecipients.length > 0 && (
        <NameList label="Campaigns without recipients" names={withoutRecipients}>
          The backup does not say who received these campaigns, so only their numbers come back:
        </NameList>
      )}
      {withoutPictures.length > 0 && (
        <NameList label="Campaigns without pictures" names={withoutPictures}>
          The backup does not have all pictures of these campaigns. Their pages will say that a part
          of the email is missing:
        </NameList>
      )}
    </>
  );
}

interface NameListProps {
  label: string;
  names: string[];
  /** The sentence above the list. */
  children: React.ReactNode;
  isWarning?: boolean;
}

function NameList({ label, names, children, isWarning = false }: NameListProps) {
  return (
    <>
      <p className={isWarning ? 'warning' : undefined}>{children}</p>
      <ul aria-label={label}>
        {names.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
    </>
  );
}
