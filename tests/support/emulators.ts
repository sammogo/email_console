/** The local Firebase emulators. "demo-" projects can never reach real Firebase. */
export const PROJECT_ID = 'demo-email-console';
export const FIRESTORE = { host: '127.0.0.1', port: 18080 };
const AUTH = 'http://127.0.0.1:19099';

export async function resetEmulators(): Promise<void> {
  const responses = await Promise.all(
    [
      `http://${FIRESTORE.host}:${FIRESTORE.port}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
      `${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`,
    ].map((url) => fetch(url, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } })),
  );
  const failed = responses.find(({ ok }) => !ok);
  if (failed) throw new Error(`Could not reset ${failed.url}: ${failed.status}`);
}
