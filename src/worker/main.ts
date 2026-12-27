/** The cloud job that Google Apps Script runs on a timer. It sends nothing yet. */
export function runQueue(): { sent: number } {
  return { sent: 0 };
}
