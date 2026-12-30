/**
 * Checks each record of a backup file, because anybody can change a file. Only what the app itself
 * saves is accepted: these paths, these fields and nothing else. The limits are those of
 * firestore.rules.
 */
import { fromBase64 } from '../../shared/base64.ts';
import { MAX_SELECTED } from '../campaigns/drafts.ts';
import { remaining, type CampaignCounts } from '../campaigns/counts.ts';
import { MAX_NAME_LENGTH as MAX_GROUP_NAME } from '../groups/groups.ts';
import { isDailyLimit } from '../sending/daily-limit.ts';
import { isValidAddress } from '../suppression/address.ts';
import { readEntry } from '../suppression/do-not-send.ts';
import {
  cleanDescription,
  descriptionProblem,
  isSmallJpeg,
  MAX_BYTES,
  MAX_PICTURES,
  MAX_WIDTH,
} from '../templates/pictures.ts';
import { isButtonAddress } from '../templates/templates.ts';
import type { BackupKind, FileBytes, SavedRecord } from './backup.ts';

type Check = (value: unknown) => boolean;
type Checks = Record<string, Check>;

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** An object with all required fields, and no fields that are in neither list. */
const shape =
  (required: Checks, optional: Checks = {}): Check =>
  (value) =>
    isObject(value) &&
    Object.keys(value).every((name) => Object.hasOwn({ ...required, ...optional }, name)) &&
    Object.entries(required).every(([name, check]) => check(value[name])) &&
    Object.entries(optional).every(([name, check]) => !(name in value) || check(value[name]));

const like =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const text =
  (longest: number, shortest = 0): Check =>
  (value) =>
    typeof value === 'string' && value.length >= shortest && value.length <= longest;
const oneOf =
  (...allowed: unknown[]): Check =>
  (value) =>
    allowed.includes(value);
const listOf =
  (check: Check, longest = Infinity): Check =>
  (value) =>
    Array.isArray(value) && value.length <= longest && value.every(check);
const isNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const isDate: Check = (value) => value instanceof Date;
const isYesOrNo: Check = (value) => typeof value === 'boolean';
const isYes: Check = (value) => value === true;
/** CAMPAIGNS chooses by the status. */
const isAny: Check = () => true;

/** An ID that the app makes, without anything that could be a part of another path. */
const ID = '[A-Za-z0-9_-]{1,100}';
const CUSTOMER_ID = '[0-9a-f]{64}';
const LINK_CODE = '[0-9a-f]{32,128}';
const isId = like(new RegExp(`^${ID}$`));
const isCustomerId = like(new RegExp(`^${CUSTOMER_ID}$`));
const isLinkCode = like(new RegExp(`^${LINK_CODE}$`));
const isAttemptId = like(/^[0-9a-f]{32}$/);
const isEmail: Check = (value) => typeof value === 'string' && isValidAddress(value);

const PERSON = { firstName: text(100), lastName: text(100), linkCode: isLinkCode };

const isCustomer = shape(
  {
    ...PERSON,
    email: isEmail,
    firstNameLower: text(200),
    lastNameLower: text(200),
    createdAt: isDate,
  },
  { groupIds: listOf(isId), neutralGreeting: isYes },
);

const TEMPLATE = {
  name: text(100, 1),
  subject: text(150, 1),
  heading: text(150),
  text: text(10_000, 1),
  buttonLabel: text(50),
  buttonUrl: text(2000),
  fallbacks: shape({ firstName: text(100), lastName: text(100), fullName: text(100) }),
  updatedAt: isDate,
};

const isTemplate: Check = (value) => {
  if (!shape(TEMPLATE)(value)) return false;
  const { buttonLabel, buttonUrl } = value as { buttonLabel: string; buttonUrl: string };
  return buttonUrl === '' ? buttonLabel === '' : buttonLabel !== '' && isButtonAddress(buttonUrl);
};

/** So that a longer text is refused before anything is made of it. */
const MAX_BYTES_TEXT = Math.ceil(MAX_BYTES / 3) * 4;
/** The bytes are only looked at here. They stay text until they are saved, to need less memory. */
const isJpeg: Check = (value) => {
  if (!shape({ $bytes: text(MAX_BYTES_TEXT) })(value)) return false;
  const bytes = fromBase64((value as FileBytes).$bytes);
  return bytes !== undefined && isSmallJpeg(bytes);
};
const isPicture = shape({
  data: isJpeg,
  type: oneOf('image/jpeg'),
  width: (value) => isNumber(value) && value > 0 && value <= MAX_WIDTH,
  height: (value) => isNumber(value) && value > 0,
  // As the app saves it: one line that a customer can read.
  alt: (value) =>
    typeof value === 'string' && cleanDescription(value) === value && !descriptionProblem(value),
  position: oneOf('above', 'below'),
});

const isBusiness = shape({
  name: text(100),
  address: text(500),
  email: text(254),
  phone: text(50),
});

const AUDIENCE = {
  everyone: isYesOrNo,
  groupIds: listOf(isId),
  customerIds: listOf(isCustomerId, MAX_SELECTED),
  linkCodes: listOf(isLinkCode),
  excludedGroupIds: listOf(isId),
};
const isAudience: Check = (value) => {
  if (!shape(AUDIENCE)(value)) return false;
  const { customerIds, linkCodes } = value as { customerIds: unknown[]; linkCodes: unknown[] };
  return customerIds.length === linkCodes.length;
};

const isCounts = (value: unknown): value is CampaignCounts =>
  shape({
    total: isNumber,
    sent: isNumber,
    failed: isNumber,
    uncertain: isNumber,
    skipped: isNumber,
  })(value) && remaining(value as CampaignCounts) >= 0;
/** In a finished campaign, nobody is left. */
const isFinalCounts: Check = (value) =>
  isCounts(value) && value.total > 0 && remaining(value) === 0;

const DRAFT = {
  name: text(100),
  status: isAny,
  templateId: text(100),
  audience: isAudience,
  createdBy: text(254, 1),
  createdAt: isDate,
};
const PREPARING = { ...DRAFT, attemptId: isAttemptId };
const CONFIRMED = {
  ...PREPARING,
  template: isTemplate,
  details: isBusiness,
  counts: isCounts,
  pictureCount: (value: unknown) => isNumber(value) && value <= MAX_PICTURES,
  confirmedBy: text(254, 1),
  confirmedAt: isDate,
};
/** The cloud job saves null when a problem is solved. */
const PROBLEM = { problem: oneOf('damaged-pictures', null) };
const isConfirmed = shape(CONFIRMED, PROBLEM);

const CAMPAIGNS: Record<string, Check> = {
  draft: shape(DRAFT),
  preparing: shape({ ...PREPARING, progressAt: isDate }),
  running: isConfirmed,
  paused: isConfirmed,
  // An earlier restore cancels a campaign that was still "preparing".
  cancelled: (value) => isConfirmed(value) || shape({ ...PREPARING, counts: isCounts })(value),
  finished: shape({ ...CONFIRMED, counts: isFinalCounts }, { ...PROBLEM, finishedAt: isDate }),
};
const isCampaign: Check = (value) => {
  const status = isObject(value) ? value['status'] : undefined;
  return (
    typeof status === 'string' && Object.hasOwn(CAMPAIGNS, status) && CAMPAIGNS[status]!(value)
  );
};

const RESULT = {
  linkCode: isLinkCode,
  status: oneOf('waiting', 'sending', 'sent', 'failed', 'uncertain', 'skipped', 'cancelled'),
  attempts: isNumber,
  attemptId: isAttemptId,
};
const RESULT_DETAILS = { neutralGreeting: isYes, reason: text(100, 1), sendingAt: isDate };
const isPerson = shape({ ...RESULT, ...PERSON, email: isEmail }, RESULT_DETAILS);
const isErased = shape(
  { ...RESULT, email: oneOf(''), firstName: oneOf(''), lastName: oneOf(''), isErased: isYes },
  RESULT_DETAILS,
);
const isRecipient: Check = (value) => isPerson(value) || isErased(value);

const isSuppression: Check = (value) =>
  shape(
    {},
    {
      unsubscribedAt: isDate,
      unsubscribedVia: oneOf('owner', 'import', 'link'),
      bouncedAt: isDate,
    },
  )(value) && readEntry(value as Record<string, unknown>) !== 'damaged';

const isLink: Check = (value) =>
  shape({ customerIds: listOf(isCustomerId) })(value) &&
  (value as { customerIds: unknown[] }).customerIds.length > 0;

const isErasure = shape(
  { customerId: isCustomerId, requestedAt: isDate, done: isYesOrNo },
  { after: text(200), isListed: isYesOrNo, left: listOf(text(200)) },
);

interface Kind {
  path: Check;
  check: Check;
}
const at = (path: string) => like(new RegExp(`^${path}$`));

const KIND_CHECKS: Record<BackupKind, Kind[]> = {
  customers: [{ path: at(`customers/${CUSTOMER_ID}`), check: isCustomer }],
  groups: [{ path: at(`groups/${ID}`), check: shape({ name: text(MAX_GROUP_NAME, 1) }) }],
  templates: [{ path: at(`templates/${ID}`), check: isTemplate }],
  templatePictures: [{ path: at(`templates/${ID}/pictures/[123]`), check: isPicture }],
  campaigns: [{ path: at(`campaigns/${ID}`), check: isCampaign }],
  campaignRecipients: [
    { path: at(`campaigns/${ID}/recipients/${CUSTOMER_ID}`), check: isRecipient },
  ],
  campaignPictures: [{ path: at(`campaigns/${ID}/pictures/[123]`), check: isPicture }],
  settings: [
    { path: at('settings/business'), check: isBusiness },
    { path: at('settings/sending'), check: shape({ dailyLimit: isDailyLimit }) },
  ],
  suppressions: [{ path: at(`suppressions/${CUSTOMER_ID}`), check: isSuppression }],
  unsubscribeLinks: [{ path: at(`unsubscribeLinks/${LINK_CODE}`), check: isLink }],
  unsubscribes: [
    {
      path: at(`unsubscribes/${LINK_CODE}`),
      check: shape({ at: isDate, applied: isYesOrNo }),
    },
  ],
  movedAddresses: [
    { path: at(`movedAddresses/${CUSTOMER_ID}`), check: shape({ linkCode: isLinkCode }) },
  ],
  erasures: [{ path: at(`erasures/${LINK_CODE}`), check: isErasure }],
};

/** Whether the app itself can have saved this as a record of this kind. */
export const isRecordOf = (kind: BackupKind, record: unknown): record is SavedRecord =>
  isObject(record) &&
  KIND_CHECKS[kind].some((one) => one.path(record['path']) && one.check(record['data']));
