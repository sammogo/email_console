/**
 * What the owner sees first: the steps to her first campaign, and after that her current campaign.
 * Everything comes from the data and nothing is ticked by hand. Opening it reads at most 10 entries,
 * however many customers there are.
 */
import type { Clock } from '../../shared/clock.ts';
import type { CustomerStore } from '../contacts/customers.ts';
import { estimateFinish, type DailyLimitStore } from '../sending/daily-limit.ts';
import {
  checkSending,
  type Sender,
  type SenderStore,
  type SendingCheck,
} from '../sending/sending-account.ts';
import type { TemplateStore } from '../templates/templates.ts';
import { checkDetails, type BusinessStore } from './business-details.ts';
import type { ConfirmedCampaign } from './campaigns.ts';
import { remaining, type CampaignCounts } from './counts.ts';
import { checkPause, finishAfterPause, hasDamagedCounts } from './progress.ts';

/** The campaign that was confirmed last. */
export interface LastCampaign {
  id: string;
  /** Can be empty. */
  name: string;
  /** Can be one that this version does not know. */
  status: string;
  counts: CampaignCounts;
}

export interface CurrentCampaigns {
  campaigns: ConfirmedCampaign[];
  /** There can be others that were not read. */
  isMore: boolean;
}

export interface CurrentCampaignStore {
  /**
   * Costs at most `atMost` reads for running and paused campaigns. Finding no running one costs a
   * read too, so then there is one place less. Paused ones never displace a running one.
   */
  listCurrent(atMost: number): Promise<CurrentCampaigns>;
  /** Reads only one. Gives undefined when no campaign was ever confirmed. */
  lastConfirmed(): Promise<LastCampaign | undefined>;
}

export interface HomeServices {
  business: Pick<BusinessStore, 'get'>;
  campaigns: CurrentCampaignStore;
  customers: Pick<CustomerStore, 'list' | 'count'>;
  dailyLimit: Pick<DailyLimitStore, 'get'>;
  senders: Pick<SenderStore, 'chosenId' | 'get'>;
  templates: Pick<TemplateStore, 'hasAny'>;
  clock: Clock;
}

/** In the order in which the owner does them. */
export type StepName = 'details' | 'customers' | 'template' | 'sender' | 'campaign';

export interface Step {
  name: StepName;
  isDone: boolean;
}

/** When the last email is expected, or why nobody can say it. */
export type Finish =
  | {
      kind: 'expected';
      date: Date;
      dailyLimit: number;
      /** Nothing is sent now, because the emails of one day are used up. */
      isLimitReached: boolean;
    }
  /** "problem" means that the cloud job cannot send this campaign. */
  | { kind: 'paused' | 'stopped' | 'problem' | 'damaged' | 'too-many' };

export interface CurrentCampaign {
  id: string;
  name: string;
  isPaused: boolean;
  counts: CampaignCounts;
  finish: Finish;
}

export type Home =
  | {
      kind: 'steps';
      steps: Step[];
      /** The first step that is not done. */
      next: StepName;
      sending: SendingCheck;
    }
  | {
      kind: 'current';
      /** The running ones in the order of sending, and then the paused ones. */
      campaigns: CurrentCampaign[];
      /** There can be others that were not read. */
      isMore: boolean;
      sending: SendingCheck;
      checkedAt: Date;
    }
  | { kind: 'last'; campaign: LastCampaign };

/** Together with the daily limit, the choice and the account, these are 10 entries. */
export const MOST_CURRENT = 7;

/** Reads the chosen account alone, because there can be many others. */
async function readChosen({ senders, clock }: HomeServices) {
  const chosenId = await senders.chosenId();
  const sender = chosenId === undefined ? undefined : await senders.get(chosenId);
  const now = clock.now();
  return { chosenId, sender, now, sending: checkSending(sender ? [sender] : [], chosenId, now) };
}

async function loadSteps(services: HomeServices): Promise<Home> {
  const { business, customers, templates } = services;
  const [details, someCustomers, hasTemplate, { sending }] = await Promise.all([
    business.get(),
    customers.list(1),
    templates.hasAny(),
    readChosen(services),
  ]);
  const before: Step[] = [
    { name: 'details', isDone: checkDetails(details).status === 'complete' },
    { name: 'customers', isDone: someCustomers.length > 0 },
    { name: 'template', isDone: hasTemplate },
    {
      name: 'sender',
      // An account that does not respond is still chosen. With a wrong clock on this device, all
      // accounts look like that, and choosing another one would not help.
      isDone: sending.status === 'ready' || sending.status === 'not-responding',
    },
  ];
  const next = before.find(({ isDone }) => !isDone)?.name ?? 'campaign';
  // These steps are only shown before the first campaign.
  return { kind: 'steps', steps: [...before, { name: 'campaign', isDone: false }], next, sending };
}

interface Situation {
  chosenId: string | undefined;
  sender: Sender | undefined;
  sending: SendingCheck;
  now: Date;
  dailyLimit: number;
  /** There can be running campaigns that were not read. */
  isMoreRunning: boolean;
}

/**
 * The last report can still count campaigns that were paused or cancelled after it, but nobody waits
 * for them. `running` must be all running campaigns.
 */
function withOnlyRunning(sender: Sender | undefined, running: ConfirmedCampaign[]) {
  if (!sender?.limitReached) return sender;
  const { limitReached } = sender;
  const queue = limitReached.queue.filter(({ campaignId }) =>
    running.some(({ id }) => id === campaignId),
  );
  return { ...sender, limitReached: { ...limitReached, queue } };
}

function finishOf(
  campaign: ConfirmedCampaign,
  waitingFirst: number,
  { chosenId, sender, sending, now, dailyLimit, isMoreRunning }: Situation,
): Finish {
  if (hasDamagedCounts(campaign)) return { kind: 'damaged' };
  if (campaign.status === 'paused') return { kind: 'paused' };
  if (campaign.problem) return { kind: 'problem' };
  if (sending.status !== 'ready') return { kind: 'stopped' };
  const { counts } = campaign;
  const pause = checkPause(campaign, { chosenId, sender }, now);
  // After the owner changed the limit, the report is out of date and emails can be sent again.
  const isCurrent =
    pause?.kind === 'limit-reached' && [undefined, dailyLimit].includes(pause.dailyLimit);
  if (isCurrent) {
    const date = finishAfterPause(pause, counts, dailyLimit);
    return { kind: 'expected', date, dailyLimit, isLimitReached: true };
  }
  // Nobody knows how many emails of the others come first.
  if (isMoreRunning) return { kind: 'too-many' };
  const emails = remaining(counts);
  const date = estimateFinish({ emails, waitingFirst, limit: dailyLimit, now })!;
  return { kind: 'expected', date, dailyLimit, isLimitReached: false };
}

async function loadCurrent(
  services: HomeServices,
  { campaigns: found, isMore }: CurrentCampaigns,
): Promise<Home> {
  const [dailyLimit, chosen] = await Promise.all([services.dailyLimit.get(), readChosen(services)]);
  // The cloud job sends the oldest first.
  const oldestFirst = found.toSorted((a, b) => a.confirmedAt.getTime() - b.confirmedAt.getTime());
  const running = oldestFirst.filter(({ status }) => status === 'running');
  const paused = oldestFirst.filter(({ status }) => status === 'paused');
  // Running ones are read first, so only they can take all places.
  const isMoreRunning = running.length === MOST_CURRENT;
  const sender = isMoreRunning ? chosen.sender : withOnlyRunning(chosen.sender, running);
  const situation = { ...chosen, sender, dailyLimit, isMoreRunning };
  let waitingFirst = 0;
  const campaigns = [...running, ...paused].map((campaign) => {
    const { id, name, status, counts } = campaign;
    const finish = finishOf(campaign, waitingFirst, situation);
    // The others use up nothing of the daily limit.
    if (finish.kind === 'expected') waitingFirst += remaining(counts);
    return { id, name, isPaused: status === 'paused', counts, finish };
  });
  const { sending, now: checkedAt } = chosen;
  return { kind: 'current', campaigns, isMore, sending, checkedAt };
}

async function load(services: HomeServices): Promise<Home> {
  const current = await services.campaigns.listCurrent(MOST_CURRENT);
  if (current.campaigns.length > 0) return loadCurrent(services, current);
  // One after another, so that the steps cost no reads after the first campaign.
  const campaign = await services.campaigns.lastConfirmed();
  return campaign ? { kind: 'last', campaign } : loadSteps(services);
}

/** Fails when anything cannot be read, so that no step is wrongly open or ticked. */
export async function loadHome(services: HomeServices): Promise<Home> {
  try {
    return await load(services);
  } catch (error) {
    // Only counting reliably reports that the free limit is used up. Then this fails with that.
    await services.customers.count();
    throw error;
  }
}
