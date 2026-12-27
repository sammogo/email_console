import { globSync, readFileSync } from 'node:fs';

export const readTicketFiles = () =>
  globSync('docs/tickets/**/{EC,H}-*.md')
    .map((path) => path.replaceAll('\\', '/'))
    .sort()
    .map((path) => ({ path, content: readFileSync(path, 'utf8') }));
