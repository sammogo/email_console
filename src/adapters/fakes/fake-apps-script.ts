import type {
  AppsScript,
  AppsScriptBlob,
  FetchOptions,
  FetchResponse,
  MailOptions,
} from '../apps-script/globals.ts';

/** How Firestore answers a query that finds nothing. */
const NOTHING_FOUND = [{ readTime: '2026-01-05T09:00:00.123456Z' }];

/** Google Apps Script without the internet. It records requests and emails. */
export class FakeAppsScript implements AppsScript {
  properties: Record<string, string> = {
    PROJECT_ID: 'demo-example-shop',
    SITE_URL: 'https://shop.example.com',
  };
  token = 'made-up-token';
  readonly requests: { url: string; options: FetchOptions }[] = [];
  readonly emails: MailOptions[] = [];
  emailsLeft = 100;
  /** Gmail throws this instead of accepting an email or telling how many are left. */
  mailProblem: Error | undefined;
  /** Another run of the same script holds it. */
  isLockedElsewhere = false;
  /** This run holds it. */
  isLocked = false;
  readonly #answers: ({ code: number; text: string } | Error)[] = [];

  /** The next request gets this answer. A text is sent as it is, and other values as JSON. */
  answer(body: unknown, code = 200): void {
    this.#answers.push({ code, text: typeof body === 'string' ? body : JSON.stringify(body) });
  }

  /** The next request ends without an answer. */
  loseAnswer(error = new Error('Address unavailable')): void {
    this.#answers.push(error);
  }

  readonly UrlFetchApp = {
    fetch: (url: string, options: FetchOptions): FetchResponse => {
      this.requests.push({ url, options });
      const answer = this.#answers.shift() ?? { code: 200, text: JSON.stringify(NOTHING_FOUND) };
      if (answer instanceof Error) throw answer;
      return { getResponseCode: () => answer.code, getContentText: () => answer.text };
    },
  };

  readonly ScriptApp = { getOAuthToken: () => this.token };

  readonly LockService = {
    getScriptLock: () => ({
      tryLock: () => {
        this.isLocked = !this.isLockedElsewhere;
        return this.isLocked;
      },
      releaseLock: () => {
        this.isLocked = false;
      },
    }),
  };

  readonly PropertiesService = {
    getScriptProperties: () => ({ getProperty: (name: string) => this.properties[name] ?? null }),
  };

  readonly MailApp = {
    sendEmail: (options: MailOptions) => {
      this.#failIfAsked();
      this.emails.push(options);
    },
    getRemainingDailyQuota: () => {
      this.#failIfAsked();
      return this.emailsLeft;
    },
  };

  /** As in Apps Script, bytes are plain lists with numbers from -128 to 127. */
  readonly Utilities = {
    base64Decode: (encoded: string): number[] => {
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) throw new Error('Could not decode string.');
      return [...new Int8Array(bytes)];
    },
    newBlob: (data: number[], contentType: string, name: string): AppsScriptBlob => {
      const isByte = (one: number) => Number.isInteger(one) && one >= -128 && one <= 127;
      if (!Array.isArray(data) || !data.every(isByte)) throw new Error('Cannot convert to Byte[].');
      return { getBytes: () => [...data], getContentType: () => contentType, getName: () => name };
    },
  };

  #failIfAsked(): void {
    if (this.mailProblem) throw this.mailProblem;
  }
}
