import { setLogLevel } from 'firebase/app';
import type { Access } from '../modules/access/access.ts';
import type { RestoreServices } from '../modules/backup/plan-restore.ts';
import type { BusinessServices } from '../modules/campaigns/business-details.ts';
import type { AttemptStore } from '../modules/campaigns/confirm.ts';
import type { CampaignStore } from '../modules/campaigns/counts.ts';
import type { DraftStore } from '../modules/campaigns/drafts.ts';
import type { CurrentCampaignStore } from '../modules/campaigns/home.ts';
import type { AddServices, CustomerStore } from '../modules/contacts/customers.ts';
import type { ImportStore } from '../modules/contacts/import-customers.ts';
import type { GroupServices } from '../modules/groups/groups.ts';
import type { DailyLimitServices } from '../modules/sending/daily-limit.ts';
import type { SenderServices } from '../modules/sending/sending-account.ts';
import type { TestEmailServices } from '../modules/sending/test-email.ts';
import type { SuppressionServices } from '../modules/suppression/do-not-send.ts';
import type { TemplateServices } from '../modules/templates/templates.ts';
import { browserPictures } from './browser-pictures.ts';
import { connectHosted } from './connect-hosted.ts';
import { FirebaseAccess } from './firebase-access.ts';
import { FirebaseBackups } from './firebase-backups.ts';
import { FirebaseBusiness } from './firebase-business.ts';
import { FirebaseCampaigns } from './firebase-campaigns.ts';
import { FirebaseCustomers } from './firebase-customers.ts';
import { FirebaseDailyLimit } from './firebase-daily-limit.ts';
import { FirebaseGroups } from './firebase-groups.ts';
import { FirebaseSenders } from './firebase-senders.ts';
import { FirebaseSuppressions } from './firebase-suppressions.ts';
import { FirebaseTemplates } from './firebase-templates.ts';
import { FirebaseTestEmails } from './firebase-test-emails.ts';
import { systemClock } from './system-clock.ts';
import { randomBytes, sha256 } from './web-crypto.ts';

/** The outside services that the screens use. */
export interface Services
  extends
    AddServices,
    RestoreServices,
    BusinessServices,
    DailyLimitServices,
    GroupServices,
    SenderServices,
    SuppressionServices,
    TemplateServices,
    TestEmailServices {
  access: Access;
  campaigns: CampaignStore & DraftStore & AttemptStore & CurrentCampaignStore;
  customers: CustomerStore & ImportStore;
  /**
   * Where the panel and the unsubscribe page are, such as "https://shop.example.com". The property
   * SITE_URL of the cloud job must hold the same address.
   */
  siteAddress: string;
}

/**
 * Connects to real Firebase on the hosted site, and only to the emulators during development.
 * `origin` is where the panel is open, such as "https://shop.example.com".
 */
export async function connect(origin: string): Promise<Services> {
  // After a failed request, Firestore writes the whole request to the console, with customer details.
  setLogLevel('silent');
  const connection = import.meta.env.DEV
    ? (await import('./connect-local.ts')).connectLocal()
    : await connectHosted();
  return {
    access: new FirebaseAccess(connection),
    backups: new FirebaseBackups(connection.firestore),
    business: new FirebaseBusiness(connection.firestore),
    campaigns: new FirebaseCampaigns(connection.firestore),
    customers: new FirebaseCustomers(connection.firestore),
    dailyLimit: new FirebaseDailyLimit(connection.firestore),
    groups: new FirebaseGroups(connection.firestore),
    senders: new FirebaseSenders(connection.firestore),
    suppressions: new FirebaseSuppressions(connection.firestore),
    templates: new FirebaseTemplates(connection.firestore),
    testEmails: new FirebaseTestEmails(connection.firestore),
    pictures: browserPictures,
    clock: systemClock,
    sha256,
    randomBytes,
    // buildEmail() accepts only this name for the local computer.
    siteAddress: origin.replace(/^http:\/\/localhost(?=:|$)/, 'http://127.0.0.1'),
  };
}
