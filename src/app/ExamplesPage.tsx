import { STARTER_TEMPLATES } from '../modules/templates/starter-templates.ts';

export const EXAMPLES = '#/templates/examples';

/** Lets the owner choose an example. It opens in the editor and is saved as her own template. */
export function ExamplesPage() {
  return (
    <>
      <p>
        Choose an example. Then replace every part in square brackets, such as [product name], with
        your own words.
      </p>
      <ul className="list" aria-label="Examples">
        {STARTER_TEMPLATES.map(({ id, content }) => (
          <li key={id}>
            <a href={`${EXAMPLES}/${id}`}>{content.name}</a>
          </li>
        ))}
      </ul>
      <p>
        <a href="#/templates">Back to Templates</a>
      </p>
    </>
  );
}
