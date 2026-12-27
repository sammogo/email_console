/** Finds customer data and secrets in files that are about to be committed. */

export interface FileContent {
  path: string;
  content: string;
}

export interface Problem {
  path: string;
  line: number;
  message: string;
}

const FIXTURES = 'tests/fixtures/';
/** Written by npm. It can contain the public addresses of package authors. */
const PACKAGE_LIST = 'package-lock.json';
const DATA_FILE = /\.(csv|xlsx?|tsv)$/i;
const SECRET_FILE =
  /(^|\/)(\.env(\.(?!example$)[^/]*)?|\.clasprc\.json|client_secret[^/]*\.json|[^/]*service-?account[^/]*\.json|[^/]*\.(pem|key|p12))$/i;
const EMAIL = /[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi;
const SAFE_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;

const SECRETS: { name: string; pattern: RegExp }[] = [
  { name: 'a private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'a Google API key', pattern: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'a Google OAuth client secret', pattern: /GOCSPX-[0-9A-Za-z_-]{20,}/ },
  { name: 'a Google refresh token', pattern: /\b1\/\/0[0-9A-Za-z_-]{30,}/ },
  { name: 'a GitHub token', pattern: /\bgh[pousr]_[0-9A-Za-z]{36,}/ },
];

function isSafeEmail(email: string, allowed: ReadonlySet<string>): boolean {
  const domain = email.slice(email.lastIndexOf('@') + 1);
  return SAFE_DOMAIN.test(domain) || allowed.has(email.toLowerCase());
}

export function findPrivateData(file: FileContent, allowedEmails: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  const allowed = new Set(allowedEmails.map((email) => email.toLowerCase()));

  if (DATA_FILE.test(file.path) && !file.path.startsWith(FIXTURES)) {
    problems.push({
      path: file.path,
      line: 0,
      message: `Data files are only allowed in ${FIXTURES}, with made-up data.`,
    });
  }
  if (SECRET_FILE.test(file.path)) {
    problems.push({ path: file.path, line: 0, message: 'This file type can hold secrets.' });
  }

  file.content.split('\n').forEach((text, index) => {
    for (const secret of SECRETS) {
      if (secret.pattern.test(text)) {
        problems.push({ path: file.path, line: index + 1, message: `Contains ${secret.name}.` });
      }
    }
    const emails = file.path === PACKAGE_LIST ? [] : (text.match(EMAIL) ?? []);
    for (const email of emails) {
      if (!isSafeEmail(email, allowed)) {
        // The address itself is not printed, so it cannot leak into logs.
        problems.push({
          path: file.path,
          line: index + 1,
          message: 'Contains a real-looking email address. Use an example.com address.',
        });
      }
    }
  });
  return problems;
}

export function formatProblems(problems: readonly Problem[]): string {
  return problems
    .map(({ path, line, message }) => `  ${line > 0 ? `${path}:${line}` : path}  ${message}`)
    .join('\n');
}
