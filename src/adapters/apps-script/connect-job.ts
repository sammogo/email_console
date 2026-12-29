import type { JobDatabase } from '../../modules/sending/job-database.ts';
import type { OwnAccount } from '../../modules/sending/own-account.ts';
import { FirestoreRest } from './firestore-rest.ts';
import type { AppsScript } from './globals.ts';
import { MailAppSender } from './mail-app-sender.ts';
import { readOwnAccount } from './own-account.ts';
import { readSettings } from './settings.ts';

export interface JobServices {
  database: JobDatabase;
  gmail: MailAppSender;
  siteAddress: string;
  account: OwnAccount | undefined;
}

/** Everything the cloud job works with. Fails when a script property is missing or wrong. */
export function connectJob(apps: AppsScript): JobServices {
  const { projectId, siteAddress } = readSettings(apps);
  return {
    database: new FirestoreRest(apps, projectId),
    gmail: new MailAppSender(apps),
    siteAddress,
    account: readOwnAccount(apps),
  };
}
