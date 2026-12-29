import { STARTER_TEMPLATES } from '../modules/templates/starter-templates.ts';

export const EXAMPLES = '#/templates/examples';

interface Props {
  /** The address of this page. The address of an example adds its ID. */
  address?: string;
  /** Where an empty template opens. Without it, there are only examples. */
  emptyAddress?: string;
  back?: { address: string; label: string };
}

/** Lets the owner choose an example. It opens in the editor and is saved as her own template. */
export function ExamplesPage({
  address = EXAMPLES,
  emptyAddress,
  back = { address: '#/templates', label: 'Back to Templates' },
}: Props) {
  return (
    <>
      {emptyAddress && (
        <>
          <p>Start with an empty template:</p>
          <p>
            <a href={emptyAddress}>Empty</a>
          </p>
        </>
      )}
      <p>
        {emptyAddress ? 'Or choose an example.' : 'Choose an example.'} Then replace every part in
        square brackets, such as [product name], with your own words.
      </p>
      <ul className="list" aria-label="Examples">
        {STARTER_TEMPLATES.map(({ id, content }) => (
          <li key={id}>
            <a href={`${address}/${id}`}>{content.name}</a>
          </li>
        ))}
      </ul>
      <p>
        <a href={back.address}>{back.label}</a>
      </p>
    </>
  );
}
