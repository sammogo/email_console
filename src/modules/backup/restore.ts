/**
 * Saves what planRestore() planned, in many steps. It can stop after each of them, and restoring the
 * same file again does the rest. The order keeps everybody blocked who is blocked on either side:
 *
 * 1. The unsubscribe links and then the old addresses. They only make a request block more.
 * 2. The do-not-send list, after looking once more at what was saved since the plan was made. From
 *    then on, an address that changes takes its block along.
 * 3. The requests to erase deleted customers that only the backup has. The cloud job finds the
 *    earlier addresses of a customer in her link, so the links are there already.
 * 4. The settings, the groups, and only now the customers. Whoever must be blocked is blocked.
 * 5. The templates, each in one step with its pictures, and the campaigns. The recipients and pictures
 *    of a campaign come before the campaign itself, so a campaign that exists is complete.
 *
 * Each step reads again what it changes, because other people and the cloud job can change data at
 * any time. Somebody or something that was deleted after the plan was made does not come back. A
 * step that saves customers or recipients also looks for new requests to erase somebody.
 */
import { inSteps } from '../../shared/in-steps.ts';
import { isSame } from '../../shared/is-same.ts';
import type { BusinessDetails } from '../campaigns/business-details.ts';
import { eraseIfDeleted } from '../campaigns/restore-campaign.ts';
import { restoreCustomer } from '../contacts/restore-customers.ts';
import { nameKey } from '../groups/groups.ts';
import { numberedName, type RestoredGroups } from '../groups/restore-groups.ts';
import { ERASURES } from '../sending/erased.ts';
import { readEntry, type Suppression } from '../suppression/do-not-send.ts';
import { blocksToRestore, restoreEntry } from '../suppression/restore-blocks.ts';
import { idOf, type RestoreStep, type SavedRecord } from './backup.ts';
import { deletedCodes, unknownRequests } from './deleted-customers.ts';
import {
  checkWanted,
  countTemplateWrites,
  groupsIn,
  groupWrites,
  readAll,
  restoreSetting,
  restoreTemplate,
  Stopped,
  TOGETHER,
  toProtection,
  type PlannedCampaign,
  type PlannedRecord,
  type PlannedTemplate,
  type RestorePlan,
  type RestoreServices,
} from './plan-restore.ts';
import { picturePaths, picturesToRestore, toDatabase } from './restore-pictures.ts';

/** Firestore saves at most 500 records in one step, and a step also checks a few others. */
export const RECORDS_PER_STEP = 200;
export const RECIPIENTS_PER_STEP = 400;
/**
 * A template can have 0.4 MB of pictures, and Firestore accepts 10 MB in one step. The rules also look
 * up each template for its pictures, and Firestore allows 20 look-ups in one step.
 */
const TEMPLATES_PER_STEP = 5;
/** For each request, the rules look up a link and a customer. */
const ERASURES_PER_STEP = 5;

type Fields = SavedRecord['data'];

export interface RestoreProgress {
  /** How many of the planned records are finished. */
  finished: number;
}

export type RestoreResult = {
  /** The new business details, when they were saved. */
  business?: BusinessDetails;
} & (
  | { status: 'done' }
  /** It stopped after some steps. Restoring the same file again does the rest. */
  | { status: 'failed'; error: unknown }
  /** Nobody waits for it any more. */
  | { status: 'stopped' }
);

export async function restore(
  services: RestoreServices,
  plan: RestorePlan,
  isWanted: () => boolean,
  onProgress: (progress: RestoreProgress) => void,
): Promise<RestoreResult> {
  const restoring = new Restoring(services, plan, isWanted, onProgress);
  try {
    await restoring.run();
    return { status: 'done', ...restoring.saved };
  } catch (error) {
    if (error instanceof Stopped) return { status: 'stopped', ...restoring.saved };
    return { status: 'failed', error, ...restoring.saved };
  }
}

class Restoring {
  readonly #services: RestoreServices;
  readonly #plan: RestorePlan;
  readonly #isWanted: () => boolean;
  readonly #onProgress: (progress: RestoreProgress) => void;
  #finished = 0;
  /** The addresses of deleted customers whose link code the backup does not know. */
  readonly #links = new Map<string, string[]>();
  readonly saved: { business?: BusinessDetails } = {};

  constructor(
    services: RestoreServices,
    plan: RestorePlan,
    isWanted: () => boolean,
    onProgress: (progress: RestoreProgress) => void,
  ) {
    this.#services = services;
    this.#plan = plan;
    this.#isWanted = isWanted;
    this.#onProgress = onProgress;
  }

  async run(): Promise<void> {
    const { moved, settings, groups, customers, templates, campaigns, backup } = this.#plan;
    await this.#saveLinks();
    // An address that somebody left since then belongs to her, so that entry stays.
    await this.#saveAll(moved, RECORDS_PER_STEP, ({ data }, now) => now ?? data);
    await this.#saveBlocks();
    await this.#saveErasures();

    await this.#saveAll(settings, RECORDS_PER_STEP, ({ data }, now) =>
      restoreSetting(data, now, true),
    );
    const business = settings.find(({ path }) => path === 'settings/business');
    if (business) this.saved.business = business.data as unknown as BusinessDetails;
    const writes = groupWrites(this.#plan);
    for (const [index, group] of groups.changes.entries()) {
      await this.#saveGroup(group, writes[index]!);
    }
    const known = groupsIn(backup.records);
    await this.#saveAll(
      customers,
      RECORDS_PER_STEP,
      ({ data }, now) => restoreCustomer(data, now, known),
      async (step, some) => {
        // The step starts again when one of these requests is saved before the step is.
        const codes = some.map(({ data }) => data['linkCode'] as string);
        await Promise.all(codes.map((code) => step.read(`${ERASURES}/${code}`)));
        const deleted = await this.#readDeleted();
        return ({ data }) => deleted.has(data['linkCode'] as string);
      },
    );
    for (const some of inSteps(templates, TEMPLATES_PER_STEP)) await this.#saveTemplates(some);
    for (const campaign of campaigns) await this.#saveCampaign(campaign);
  }

  async #change<T>(work: (step: RestoreStep) => Promise<T>, records: number): Promise<T> {
    checkWanted(this.#isWanted);
    const result = await this.#services.backups.change(work);
    this.#finished += records;
    this.#onProgress({ finished: this.#finished });
    return result;
  }

  /**
   * `restore` gets each record as it is now, and returns how it must be. `findUnwanted` can look in
   * each step for records that must be left alone.
   */
  async #saveAll(
    records: PlannedRecord[],
    atOnce: number,
    restore: (record: PlannedRecord, now: Fields | undefined) => Fields,
    findUnwanted?: (
      step: RestoreStep,
      some: PlannedRecord[],
    ) => Promise<(record: PlannedRecord) => boolean>,
  ): Promise<void> {
    for (const some of inSteps(records, atOnce)) {
      await this.#change(async (step) => {
        const current = await Promise.all(some.map(({ path }) => step.read(path)));
        const isUnwanted = await findUnwanted?.(step, some);
        some.forEach((record, index) => {
          const now = current[index];
          // It was deleted meanwhile.
          if (isUnwanted?.(record) || (!now && !record.isNew)) return;
          const after = restore(record, now);
          if (!isSame(after, now)) step.save(record.path, after);
        });
      }, some.length);
    }
  }

  /** The rules allow only one more address in each change, so a link can need several turns. */
  async #saveLinks(): Promise<void> {
    let open = [...this.#plan.links];
    while (open.length > 0) {
      const next: typeof open = [];
      for (const some of inSteps(open, RECORDS_PER_STEP)) {
        const left = await this.#change(async (step) => {
          const paths = some.map(([code]) => `unsubscribeLinks/${code}`);
          const current = await Promise.all(paths.map((path) => step.read(path)));
          return some.flatMap(([code, ids], index): typeof open => {
            const saved = current[index]?.['customerIds'] as string[] | undefined;
            const [first, ...others] = ids.filter((id) => !saved?.includes(id));
            if (first === undefined) return [];
            step.save(paths[index]!, { customerIds: saved ? [...saved, first] : ids });
            return saved && others.length > 0 ? [[code, others]] : [];
          });
        }, some.length);
        next.push(...left);
      }
      open = next;
    }
  }

  /**
   * Somebody can have unsubscribed or moved since the plan was made. The links are complete now, so
   * whoever does so from now on is blocked with every address. This finds everybody before that.
   */
  async #saveBlocks(): Promise<void> {
    const { backups, clock } = this.#services;
    const { backup, current } = this.#plan.protection;
    const all = (collection: string) => readAll(backups, collection, this.#isWanted);
    const { moved, requests, entries } = toProtection({
      ...{ customers: [], unsubscribeLinks: [] },
      movedAddresses: await all('movedAddresses'),
      unsubscribes: await all('unsubscribes'),
      suppressions: await all('suppressions'),
    });
    const now = { ...current, moved, requests, entries };
    const blocks = blocksToRestore(backup, now, clock.now());
    for (const some of inSteps([...blocks.entries], RECORDS_PER_STEP)) {
      await this.#change((step) => block(step, new Map(some)), some.length);
    }
    // She can have got another address until her entry was saved. It is a part of her link then.
    for (const some of inSteps([...blocks.people], RECORDS_PER_STEP / 4)) {
      await this.#change(async (step) => {
        const links = await Promise.all(
          some.map(([code]) => step.read(`unsubscribeLinks/${code}`)),
        );
        const found = some.flatMap(([, reason], index) => {
          const ids = (links[index]?.['customerIds'] ?? []) as string[];
          return ids.map((id) => [id, reason] as const);
        });
        await block(step, new Map(found));
      }, 0);
    }
  }

  /**
   * Each request starts from the beginning, also when the cloud job had finished it. The campaigns
   * that are here can be older than that, and looking again does no harm.
   */
  async #saveErasures(): Promise<void> {
    for (const some of inSteps(this.#plan.erasures, ERASURES_PER_STEP)) {
      await this.#change(async (step) => {
        const read = (paths: string[]) => Promise.all(paths.map((path) => step.read(path)));
        const paths = some.map(({ linkCode }) => `${ERASURES}/${linkCode}`);
        const current = await read(paths);
        const customers = await read(some.map(({ customerId }) => `customers/${customerId}`));
        some.forEach(({ linkCode, customerId }, index) => {
          // Another device was faster, or brought her back from an older backup.
          if (current[index] || customers[index]?.['linkCode'] === linkCode) return;
          step.saveWithTime(paths[index]!, { customerId, done: false }, 'requestedAt');
        });
      }, some.length);
    }
  }

  /**
   * The version in the backup replaces a template with all its pictures. Nobody ever sees the text of
   * one version with the pictures of another one.
   */
  async #saveTemplates(templates: PlannedTemplate[]): Promise<void> {
    const writes = templates.reduce((sum, one) => sum + countTemplateWrites(one), 0);
    await this.#change(async (step) => {
      const current = await Promise.all(
        templates.map(async ({ path }) => {
          const paths = picturePaths(path);
          const found = await Promise.all(paths.map((one) => step.read(one)));
          const pictures = paths.flatMap((one, index) => {
            const data = found[index];
            return data ? [{ path: one, data }] : [];
          });
          return { text: await step.read(path), pictures };
        }),
      );
      templates.forEach(({ path, data, isNew, allPictures }, index) => {
        const { text, pictures } = current[index]!;
        // It was deleted meanwhile.
        if (!text && !isNew) return;
        const after = restoreTemplate(data, text);
        if (!isSame(after, text)) step.save(path, after);
        const { changes, removed } = picturesToRestore(allPictures, pictures);
        for (const picture of changes) step.save(picture.path, toDatabase(picture.data));
        for (const one of removed) step.remove(one);
      });
    }, writes);
  }

  /** The entry of the name makes sure that no two groups have the same one. */
  async #saveGroup(
    { id, name, isNew }: RestoredGroups['changes'][number],
    writes: number,
  ): Promise<void> {
    const path = `groups/${id}`;
    const inBackup = this.#plan.backup.records.groups.find((one) => one.path === path)!;
    const entryOf = async (one: string) =>
      `groupNames/${await this.#services.sha256(nameKey(one))}`;
    await this.#change(async (step) => {
      const now = await step.read(path);
      // Another device deleted it, or brought it back.
      if (!now === !isNew) return;
      let free = name;
      let entry = await entryOf(free);
      let owner = await step.read(entry);
      for (let number = 1; owner && owner['groupId'] !== id; number++) {
        // It keeps its name, because another device has just taken the new one.
        if (now) return;
        free = numberedName(inBackup.data['name'] as string, number);
        entry = await entryOf(free);
        owner = await step.read(entry);
      }
      const old = now && (await entryOf(now['name'] as string));
      if (old && old !== entry) step.remove(old);
      if (!owner) step.save(entry, { groupId: id });
      step.save(path, { name: free });
    }, writes);
  }

  /** The rules allow the recipients and pictures only while there is no such campaign. */
  async #saveCampaign(planned: PlannedCampaign): Promise<void> {
    const { campaign, recipients, pictures } = planned;
    /** Does nothing, and returns false, when another device has restored the campaign meanwhile. */
    const save = (work: (step: RestoreStep) => Promise<void> | void, records: number) =>
      this.#change(async (step) => {
        if (await step.read(campaign.path)) return false;
        await work(step);
        return true;
      }, records);
    const saveRecipients = async (step: RestoreStep, some: SavedRecord[]) => {
      const deleted = await this.#readDeleted();
      for (const { path, data } of some) step.save(path, eraseIfDeleted(data, deleted));
    };

    for (const some of inSteps(recipients, RECIPIENTS_PER_STEP)) {
      if (!(await save((step) => saveRecipients(step, some), some.length))) return;
    }
    if (pictures.length > 0) {
      const savePictures = (step: RestoreStep) => {
        for (const { path, data } of pictures) step.save(path, toDatabase(data));
      };
      if (!(await save(savePictures, pictures.length))) return;
    }
    // Nobody can change the list once the campaign is there, and the cloud job looks only at
    // campaigns that are there. So this is the last moment to erase whoever was deleted meanwhile.
    let { named } = planned;
    let late: SavedRecord[];
    do {
      late = [];
      const isOpen = await save(async (step) => {
        const deleted = await this.#readDeleted();
        late = named
          .filter(({ data }) => deleted.has(data['linkCode'] as string))
          .slice(0, RECIPIENTS_PER_STEP);
        for (const { path, data } of late) step.save(path, eraseIfDeleted(data, deleted));
        if (late.length === 0) step.save(campaign.path, campaign.data);
      }, 1);
      if (!isOpen) return;
      const erased = new Set(late);
      named = named.filter((one) => !erased.has(one));
    } while (late.length > 0);
  }

  /**
   * The link codes of everybody who was deleted until now, as in the plan. The requests are few, so
   * this costs less than looking for each recipient. It never stops a step that has begun.
   */
  async #readDeleted(): Promise<ReadonlySet<string>> {
    const { backups } = this.#services;
    const { backup, now } = this.#plan;
    const requests = await readAll(backups, ERASURES, () => true);
    // The addresses of somebody who was deleted do not change any more, so each link is read once.
    const codes = unknownRequests(backup.records, requests).map(({ path }) => idOf(path));
    for (const some of inSteps(
      codes.filter((code) => !this.#links.has(code)),
      TOGETHER,
    )) {
      const links = await Promise.all(some.map((code) => backups.read(`unsubscribeLinks/${code}`)));
      some.forEach((code, index) => {
        this.#links.set(code, (links[index]?.data['customerIds'] ?? []) as string[]);
      });
    }
    return deletedCodes(backup.records, requests, this.#links, now.customers);
  }
}

/** Adds these reasons to the do-not-send list, as it is at this moment. */
async function block(step: RestoreStep, reasons: Map<string, Suppression>): Promise<void> {
  const all = [...reasons].map(([id, reason]) => ({ path: `suppressions/${id}`, reason }));
  const current = await Promise.all(all.map(({ path }) => step.read(path)));
  all.forEach(({ path, reason }, index) => {
    const data = current[index];
    const now = data && readEntry(data);
    const after = restoreEntry(now, reason);
    if (after && after !== 'damaged' && !isSame(after, now)) step.save(path, { ...after });
  });
}
