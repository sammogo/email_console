/**
 * Gets the pictures of a campaign for the cloud job. A mistake here sends an email without a picture
 * that the owner approved.
 */
import type { CampaignProblem } from '../campaigns/campaigns.ts';
import { descriptionProblem, type TemplatePicture } from '../templates/pictures.ts';
import type { JobCampaign } from './job-campaign.ts';
import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';

type PicturedCampaign = Pick<JobCampaign, 'path' | 'updateTime' | 'pictureCount' | 'problem'>;

/**
 * Returns exactly the pictures that the owner confirmed, in their order. Fails when one is missing
 * or damaged, and saves this on the campaign, so that she sees why nothing is sent. An answer that
 * was lost says nothing about the pictures, so that error is passed on and not saved.
 */
export function picturesOf(database: JobDatabase, campaign: PicturedCampaign): TemplatePicture[] {
  // Most campaigns have none, and searching for them would cost a read.
  if (campaign.pictureCount === 0) return [];
  const pictures = readPictures(database, campaign);
  saveProblem(database, campaign, pictures ? null : 'damaged-pictures');
  if (!pictures) throw new JobError('damaged-pictures');
  return pictures;
}

/** Returns nothing unless all of them are there and whole. A test email has pictures too. */
export function readPictures(
  database: JobDatabase,
  { path, pictureCount }: Pick<PicturedCampaign, 'path' | 'pictureCount'>,
): TemplatePicture[] | undefined {
  const collection = `${path}/pictures`;
  // A search, because it also answers when one of them has a value that the job does not know.
  const found = database.find({
    ...{ collection, field: 'type', is: 'image/jpeg' },
    // One more, to notice a picture that does not belong to the campaign.
    limit: pictureCount + 1,
  });
  const pictures = Array.from({ length: pictureCount }, (_, index) =>
    toPicture(found.find((record) => record.path === `${collection}/${index + 1}`)),
  ).filter((picture) => picture !== undefined);
  return pictures.length === pictureCount && found.length === pictureCount ? pictures : undefined;
}

/** Accepts only what buildEmail() accepts, because that would blame the recipient. */
export function toPicture(
  record: Pick<StoredRecord, 'data'> | undefined,
): TemplatePicture | undefined {
  const picture = (record?.data ?? {}) as Partial<TemplatePicture>;
  const { data, width, alt, position } = picture;
  const isWhole =
    data instanceof Uint8Array &&
    data.length > 0 &&
    typeof width === 'number' &&
    width > 0 &&
    typeof alt === 'string' &&
    !descriptionProblem(alt) &&
    (position === 'above' || position === 'below');
  return isWhole ? (picture as TemplatePicture) : undefined;
}

/** Saves it only when it is new. The database cannot remove a field, so null means "no problem". */
function saveProblem(
  database: JobDatabase,
  campaign: PicturedCampaign,
  problem: CampaignProblem | null,
): void {
  if (campaign.problem === problem) return;
  // This run knows it from now on, whether or not it can be saved.
  campaign.problem = problem;
  const { path, updateTime } = campaign;
  const result = database.save([{ path, updateTime, data: { problem } }]);
  // Otherwise another run changed the campaign meanwhile, and the next run tries again.
  if (result.status === 'saved') campaign.updateTime = result.updateTimes[0]!;
}
