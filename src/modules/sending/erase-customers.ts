/**
 * Erases the names and addresses of deleted customers from campaigns and test emails.
 *
 * The panel saves a request `erasures/{link code}` in the same step in which it deletes a customer.
 * Every connected account applies the open requests. For each request, the job looks once at every
 * campaign, page by page, and saves how far it got. A campaign that is not ready stays in `left`, and
 * later runs look only at that one again. The request is done when nothing is left.
 *
 * - An entry is only hers when it also has her link code. Somebody else can have the address by now.
 * - An entry that is "sending" is not touched. A change of any kind would give it another update time,
 *   and then the result of a sent email could not be saved any more.
 * - Every change needs the record as it was read. So a run can stop at any place, and two runs can
 *   apply the same request, without counting anybody twice.
 *
 * What stays: the customer ID and link code of an entry, of `audience` and of `unsubscribeLinks`. They
 * are no name or address, and the links in old emails need them.
 */
import type { Clock } from '../../shared/clock.ts';
import { inSteps } from '../../shared/in-steps.ts';
import { isSame } from '../../shared/is-same.ts';
import { DELETED, ERASED, ERASURES, NOBODY } from './erased.ts';
import { readCounted, type CountedCampaign } from './job-campaign.ts';
import type { JobDatabase, RecordChange, RecordQuery, StoredRecord } from './job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { TEST_EMAILS } from './job-test-email.ts';
import { readEach } from './read-each.ts';
import { saveOutcome } from './save-outcome.ts';

/** How many requests, campaigns or tests are handled together. */
const PAGE = 10;
/** Firestore saves at most 500 records in one step. */
const CHANGES_PER_STEP = 100;
/** Then the emails get their turn, and the next run continues. */
const LONGEST = 60_000;
/** No new step starts after this many reads. A run every 10 minutes then stays in the free limit. */
const MAX_READS = 200;
/**
 * The panel reads the customers shortly before it starts to prepare a draft. So for this long, a
 * draft can still get a customer who was just deleted.
 */
const DRAFTS_CHANGE = 5 * 60_000;
/** These concern only one record, so everything else goes on. */
const LOCAL_PROBLEMS: JobProblem[] = [
  'refused-request',
  'damaged-record',
  'result-not-saved',
  'damaged-campaign',
];

/** What is saved in the request, so that the next run can continue. */
interface Progress {
  /** All campaigns up to this path were looked at. */
  after: string;
  /** All campaigns were looked at once. */
  isListed: boolean;
  /** What must be looked at again: paths of campaigns, and `testEmails`. */
  left: string[];
}

interface Request {
  record: StoredRecord;
  code: string;
  /** Every customer ID that she ever had with this code. */
  ids: string[];
  /** Some of her IDs cannot be read. */
  isDamaged: boolean;
  /** An attempt to confirm a draft can still use what it read before she was deleted. */
  isRecent: boolean;
  after: string;
  isListed: boolean;
  left: Set<string>;
}

/** A recipient whose email is decided. Only her name and address must go. */
interface Decided {
  change: RecordChange;
  /** Looks at her again in a later run. */
  keep: () => void;
}

/**
 * Applies the open requests. One that cannot be finished stays open, and the first problem is thrown
 * after the others had their turn.
 */
export function eraseCustomers(database: JobDatabase, clock: Clock): void {
  new Erasing(database, clock).run();
}

class Erasing {
  readonly #database: JobDatabase;
  readonly #clock: Clock;
  readonly #startedAt: number;
  #reads = 0;
  #problem: JobError | undefined;

  constructor(database: JobDatabase, clock: Clock) {
    this.#database = database;
    this.#clock = clock;
    this.#startedAt = this.#now();
  }

  run(): void {
    let after: string | undefined = '';
    while (after !== undefined && !this.#isOver()) {
      const query = { collection: ERASURES, field: 'done', is: false, limit: PAGE, after };
      const found = this.#find(query);
      if (found.length > 0) this.#apply(found);
      after = nextAfter(found);
    }
    if (this.#problem) throw this.#problem;
  }

  #apply(records: StoredRecord[]): void {
    const requests = this.#readRequests(records);
    this.#lookAgain(requests);
    for (const request of requests) {
      if (request.left.has(TEST_EMAILS)) this.#eraseTests(request);
    }
    this.#lookAtOthers(requests);
    for (const request of requests) this.#saveProgress(request);
  }

  #readRequests(records: StoredRecord[]): Request[] {
    const codes = records.map(({ path }) => path.slice(path.lastIndexOf('/') + 1));
    const links = this.#read(codes.map((code) => `unsubscribeLinks/${code}`));
    return records.map((record, index) => {
      const { customerId, requestedAt } = record.data;
      const link = links[index];
      // Without a link, she never had another address.
      const linked = link ? link.data['customerIds'] : [];
      const others: unknown[] = Array.isArray(linked) ? linked : [undefined];
      const all = [customerId, ...others];
      const ids = all.filter(isId);
      const { after, isListed, left } = readProgress(record);
      const age = requestedAt instanceof Date ? this.#now() - requestedAt.getTime() : Infinity;
      return {
        record,
        code: codes[index]!,
        ids: [...new Set(ids)],
        isDamaged: ids.length < all.length,
        isRecent: age < DRAFTS_CHANGE,
        after,
        isListed,
        left: new Set(left),
      };
    });
  }

  /** The campaigns that were not ready in an earlier run. */
  #lookAgain(requests: Request[]): void {
    const paths = new Set(requests.flatMap(({ left }) => [...left]));
    paths.delete(TEST_EMAILS);
    for (const step of inSteps([...paths], PAGE)) {
      if (this.#isOver()) return;
      const campaigns = this.#read(step);
      step.forEach((path, index) => {
        // The owner deleted this draft, with all its recipients.
        if (!campaigns[index]) for (const { left } of requests) left.delete(path);
      });
      const found = campaigns.filter((campaign) => campaign !== undefined);
      this.#eraseIn(found, requests, ({ left }, path) => left.has(path));
    }
  }

  /** The campaigns that no run has looked at yet. */
  #lookAtOthers(requests: Request[]): void {
    const open = requests.filter(({ isListed }) => !isListed);
    if (open.length === 0) return;
    let after = open.map((request) => request.after).sort()[0];
    while (after !== undefined && !this.#isOver()) {
      const found = this.#find({ collection: 'campaigns', limit: PAGE, after });
      this.#eraseIn(found, open, (request, path) => path > request.after);
      after = nextAfter(found);
      for (const request of open) {
        if (after === undefined) request.isListed = true;
        else if (after > request.after) request.after = after;
      }
    }
  }

  /** Looks for these customers in these campaigns. What is not ready is in `left` afterwards. */
  #eraseIn(
    campaigns: StoredRecord[],
    requests: Request[],
    isWanted: (request: Request, path: string) => boolean,
  ): void {
    const entries = campaigns.flatMap((campaign) =>
      requests
        .filter((request) => isWanted(request, campaign.path))
        .flatMap((request) => {
          const { left, ids, isRecent } = request;
          const { status } = campaign.data;
          const keep = () => void left.add(campaign.path);
          left.delete(campaign.path);
          if (status === 'preparing' || (status === 'draft' && isRecent)) keep();
          // Only the attempt itself may change the list now.
          if (status === 'preparing') return [];
          return ids.map((id) => ({
            ...{ campaign, code: request.code, keep },
            path: `${campaign.path}/recipients/${id}`,
          }));
        }),
    );
    const records = this.#read(entries.map(({ path }) => path));
    const decided = entries.flatMap(({ campaign, code, keep }, index): Decided[] => {
      const entry = records[index];
      if (!entry || entry.data['isErased'] === true) return [];
      const { linkCode, status } = entry.data;
      if (typeof linkCode !== 'string') {
        // Nobody knows whether this is she.
        this.#problem ??= new JobError('damaged-record');
        keep();
        return [];
      }
      if (linkCode !== code) return [];
      if (campaign.data['status'] === 'draft') {
        this.#attempt(() => this.#removeLeftover(campaign, entry), keep);
        return [];
      }
      if (status === 'sending') {
        keep();
        return [];
      }
      if (status === 'waiting' && isOpen(campaign)) {
        this.#attempt(() => this.#skip(campaign, entry), keep);
        return [];
      }
      // Also when she is waiting in a cancelled campaign: she did not get it because of that.
      const { path, updateTime } = entry;
      return [{ change: { path, updateTime, data: ERASED }, keep }];
    });
    for (const step of inSteps(decided, CHANGES_PER_STEP)) this.#eraseDecided(step);
  }

  /** She was saved by an attempt that stopped. It counts nobody yet, so she can go completely. */
  #removeLeftover(campaign: StoredRecord, { path }: StoredRecord): boolean {
    // This changes nothing in the draft. It only makes sure that no new attempt has started.
    const unchanged = {
      ...{ path: campaign.path, updateTime: campaign.updateTime },
      data: { status: 'draft' },
    };
    const result = this.#database.save([unchanged], [path]);
    if (result.status === 'changed') return false;
    campaign.updateTime = result.updateTimes[0]!;
    return true;
  }

  /**
   * Counts her as skipped, exactly once. This can finish the campaign. When the owner cancels it at
   * this moment, nothing is saved, and the next run erases only her name and address.
   */
  #skip(campaign: StoredRecord, entry: StoredRecord): boolean {
    const counted: CountedCampaign = readCounted(campaign);
    const services = { database: this.#database, clock: this.#clock };
    const isSaved = saveOutcome(services, counted, entry, DELETED, OPEN);
    // The next customer in this campaign needs the new counts.
    campaign.updateTime = counted.updateTime;
    Object.assign(campaign.data, { status: counted.status, counts: counted.counts });
    return isSaved;
  }

  #eraseDecided(decided: Decided[]): void {
    const save = (some: Decided[]) =>
      this.#database.save(some.map(({ change }) => change)).status === 'saved';
    let isSaved = false;
    this.#attempt(
      () => (isSaved = save(decided)),
      () => {},
    );
    // One of them stopped all others, so each gets its own turn.
    if (!isSaved) for (const one of decided) this.#attempt(() => save([one]), one.keep);
  }

  /** Not while it is being sent. Its last result erases the names too. */
  #eraseTests({ ids, left }: Request): void {
    if (this.#isOver()) return;
    left.delete(TEST_EMAILS);
    const keep = () => void left.add(TEST_EMAILS);
    for (const id of ids) {
      let after: string | undefined = '';
      while (after !== undefined) {
        const query = { collection: TEST_EMAILS, field: 'customerId', is: id, limit: PAGE, after };
        const found = this.#find(query);
        for (const { path, updateTime, data } of found) {
          if (data['status'] === 'sending') keep();
          else {
            const change = { path, updateTime, data: NOBODY };
            this.#attempt(() => this.#database.save([change]).status === 'saved', keep);
          }
        }
        after = nextAfter(found);
        if (after !== undefined && this.#isOver()) {
          keep();
          return;
        }
      }
    }
  }

  #saveProgress(request: Request): void {
    const { record, after, isListed, isDamaged } = request;
    const { path, updateTime } = record;
    const progress = { after, isListed, left: [...request.left].sort() };
    const isDone = isListed && request.left.size === 0 && !isDamaged;
    if (isDamaged) this.#problem ??= new JobError('damaged-record');
    if (!isDone && isSame(progress, readProgress(record))) return;
    const data = { ...progress, done: isDone };
    // When this is refused, another run saved its own progress. The next run continues from there.
    this.#attempt(
      () => this.#database.save([{ path, updateTime, data }]).status === 'saved',
      () => {},
    );
  }

  /** Does one change. When it is not certainly saved, `onOpen` is called. */
  #attempt(change: () => boolean, onOpen: () => void): void {
    try {
      if (!change()) onOpen();
    } catch (error) {
      if (!(error instanceof JobError && LOCAL_PROBLEMS.includes(error.problem))) throw error;
      this.#problem ??= error;
      onOpen();
    }
  }

  #find(query: RecordQuery): StoredRecord[] {
    const found = this.#database.find(query);
    this.#reads += Math.max(1, found.length);
    return found;
  }

  #read(paths: string[]): (StoredRecord | undefined)[] {
    this.#reads += paths.length;
    return readEach(this.#database, paths);
  }

  #isOver = (): boolean => this.#reads >= MAX_READS || this.#now() - this.#startedAt >= LONGEST;

  #now(): number {
    return this.#clock.now().getTime();
  }
}

/** Where the next page starts, or nothing when this was the last one. */
const nextAfter = (found: StoredRecord[]): string | undefined =>
  found.length < PAGE ? undefined : found[PAGE - 1]!.path;

/** Only in these campaigns can somebody who is waiting still get her email. */
const OPEN: readonly unknown[] = ['running', 'paused'];
const isOpen = ({ data: { status } }: StoredRecord): boolean => OPEN.includes(status);

/** Anything else would make Firestore refuse everything that is read together with it. */
const isId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9-]+$/.test(id);

/** Starts again when it is damaged, because looking twice does no harm. */
function readProgress({ data }: StoredRecord): Progress {
  const { after, isListed, left } = data;
  const isWhole =
    typeof after === 'string' &&
    typeof isListed === 'boolean' &&
    Array.isArray(left) &&
    left.every((path) => path === TEST_EMAILS || /^campaigns\/[^/]+$/.test(String(path)));
  return isWhole
    ? { after, isListed, left: left as string[] }
    : { after: '', isListed: false, left: [TEST_EMAILS] };
}
