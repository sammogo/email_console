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

/** A file. Its bytes go from -128 to 127. */
export interface AppsScriptBlob {
  getBytes(): number[];
  getContentType(): string | null;
  getName(): string | null;
}

export interface MailOptions {
  to: string;
  name: string;
  subject: string;
  body: string;
  htmlBody: string;
  /** The HTML shows the picture with the name "picture1" as `cid:picture1`. */
  inlineImages?: Record<string, AppsScriptBlob>;
}

export interface AppsScript {
  UrlFetchApp: { fetch(url: string, options: FetchOptions): FetchResponse };
  ScriptApp: { getOAuthToken(): string };
  LockService: {
    getScriptLock(): { tryLock(milliseconds: number): boolean; releaseLock(): void };
  };
  PropertiesService: { getScriptProperties(): { getProperty(name: string): string | null } };
  MailApp: { sendEmail(options: MailOptions): void; getRemainingDailyQuota(): number };
  Utilities: {
    base64Decode(encoded: string): number[];
    newBlob(data: number[], contentType: string, name: string): AppsScriptBlob;
  };
}

declare const UrlFetchApp: AppsScript['UrlFetchApp'];
declare const ScriptApp: AppsScript['ScriptApp'];
declare const LockService: AppsScript['LockService'];
declare const PropertiesService: AppsScript['PropertiesService'];
declare const MailApp: AppsScript['MailApp'];
declare const Utilities: AppsScript['Utilities'];

/** The real services. They exist only inside Apps Script. */
export const appsScript = (): AppsScript => ({
  UrlFetchApp,
  ScriptApp,
  LockService,
  PropertiesService,
  MailApp,
  // Only pictures need it, so a simulated Apps Script may leave it out.
  get Utilities() {
    return Utilities;
  },
});
