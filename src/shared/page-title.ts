const APP_NAME = 'Email Console';

/** Builds a page title, such as "Clients · Email Console". */
export function pageTitle(page?: string): string {
  const name = page?.trim();
  return name ? `${name} · ${APP_NAME}` : APP_NAME;
}
