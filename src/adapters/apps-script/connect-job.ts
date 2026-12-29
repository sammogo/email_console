import type { JobDatabase } from '../../modules/sending/job-database.ts';
import { FirestoreRest } from './firestore-rest.ts';
import type { AppsScript } from './globals.ts';
import { MailAppSender } from './mail-app-sender.ts';
import { readSettings } from './settings.ts';

export interface JobServices {
  database: JobDatabase;
  gmail: MailAppSender;
  siteAddress: string;
}

/** Everything the cloud job works with. Fails when a script property is missing or wrong. */
export function connectJob(apps: AppsScript): JobServices {
  const { projectId, siteAddress } = readSettings(apps);
  return {
    database: new FirestoreRest(apps, projectId),
    gmail: new MailAppSender(apps),
    siteAddress,
  };
}
