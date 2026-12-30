/** What the cloud job needs from the database. Every call is finished when it returns. */

export type FieldValue =
  null | boolean | number | string | Date | FieldValue[] | { [name: string]: FieldValue };
export type Fields = Record<string, FieldValue>;

export interface StoredRecord {
  /** Such as "campaigns/{id}/recipients/{customerId}". */
  path: string;
  /** Exactly as the database gave it, because a Date is not precise enough to notice a change. */
  updateTime: string;
  /** Not checked. Times are Dates, in whole milliseconds. */
  data: Record<string, unknown>;
}

export type RecordQuery = {
  /** Such as "campaigns" or "campaigns/{id}/recipients". */
  collection: string;
  limit: number;
} & (
  | {
      field: string;
      is: string | boolean;
      /** Sorts by path, and finds only what comes after this one. Empty for the first page. */
      after?: string;
    }
  /** Finds this time and everything later. */
  | { field: string; from: Date }
  /** Finds every record, page by page. */
  | { field?: undefined; after: string }
);

export interface RecordChange {
  path: string;
  /** The time of the record that was read. Undefined when there must not be a record yet. */
  updateTime: string | undefined;
  /** Replaces these fields completely, also when they hold other fields. The rest stays. */
  data: Fields;
}

export type SaveResult =
  /** The new update times, in the order of the changes. */
  | { status: 'saved'; updateTimes: string[] }
  /** Changed meanwhile: a record is not as it was read. Nothing was saved. */
  | { status: 'changed' };

/**
 * Problems with the database are a JobError. After a failed save, only "maybe-saved" leaves open
 * whether it was saved. With every other error, nothing was saved.
 */
export interface JobDatabase {
  /**
   * In no special order without `after`, because any other sorting than by path would need an index.
   * A record with a value of an unknown kind comes without any data, so that it cannot hide the
   * others.
   */
  find(query: RecordQuery): StoredRecord[];
  /**
   * Reads records in one call, in this order. Undefined means that there is certainly none. Fails
   * with "damaged-record" when one of them has a value of an unknown kind.
   */
  read(paths: string[]): (StoredRecord | undefined)[];
  /**
   * Saves all changes in one step, or none of them. The records in `removed` are deleted in the same
   * step. One that is already gone is fine.
   */
  save(changes: RecordChange[], removed?: string[]): SaveResult;
}
