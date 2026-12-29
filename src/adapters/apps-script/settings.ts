import { JobError } from '../../modules/sending/job-problem.ts';
import type { AppsScript } from './globals.ts';

export interface JobSettings {
  projectId: string;
  /** Where the unsubscribe page is, as buildEmail() needs it. */
  siteAddress: string;
}

const PROJECT_ID = /^[a-z0-9-]+$/;
/** A name with a dot and letters at the end, so neither "localhost" nor "127.0.0.1". */
const SITE_URL = /^https:\/\/(?:[a-z0-9-]+\.)+(?!localhost\b)[a-z][a-z0-9-]*\/?$/;

/** Reads the script properties, which are the only place that holds these values. */
export function readSettings({ PropertiesService }: AppsScript): JobSettings {
  const properties = PropertiesService.getScriptProperties();
  // A copied value often comes with a space.
  const read = (name: string) => (properties.getProperty(name) ?? '').trim();
  const projectId = read('PROJECT_ID');
  if (!projectId) throw new JobError('no-project-id');
  if (!PROJECT_ID.test(projectId)) throw new JobError('invalid-project-id');
  const siteAddress = read('SITE_URL').toLowerCase();
  if (!siteAddress) throw new JobError('no-site-url');
  if (!SITE_URL.test(siteAddress)) throw new JobError('invalid-site-url');
  return { projectId, siteAddress };
}
