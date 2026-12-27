import { pageTitle } from '../shared/page-title.ts';

export function App() {
  return (
    <main>
      <h1>{pageTitle()}</h1>
      <p>Setup is complete. Features are coming soon.</p>
    </main>
  );
}
