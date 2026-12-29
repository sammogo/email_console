/** The parts of Google Apps Script that the cloud job uses. Tests pass in FakeAppsScript. */

export interface FetchOptions {
  method: 'post';
  contentType: string;
  headers: Record<string, string>;
  payload: string;
  muteHttpExceptions: boolean;
}

export interface FetchResponse {
  getResponseCode(): number;
  getContentText(): string;
}

export interface MailOptions {
  to: string;
  name: string;
  subject: string;
  body: string;
  htmlBody: string;
}

export interface AppsScript {
  UrlFetchApp: { fetch(url: string, options: FetchOptions): FetchResponse };
  ScriptApp: { getOAuthToken(): string };
  LockService: {
    getScriptLock(): { tryLock(milliseconds: number): boolean; releaseLock(): void };
  };
  PropertiesService: { getScriptProperties(): { getProperty(name: string): string | null } };
  MailApp: { sendEmail(options: MailOptions): void; getRemainingDailyQuota(): number };
}

declare const UrlFetchApp: AppsScript['UrlFetchApp'];
declare const ScriptApp: AppsScript['ScriptApp'];
declare const LockService: AppsScript['LockService'];
declare const PropertiesService: AppsScript['PropertiesService'];
declare const MailApp: AppsScript['MailApp'];

/** The real services. They exist only inside Apps Script. */
export const appsScript = (): AppsScript => ({
  UrlFetchApp,
  ScriptApp,
  LockService,
  PropertiesService,
  MailApp,
});
