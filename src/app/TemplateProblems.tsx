import { MAX_DESCRIPTION } from '../modules/templates/pictures.ts';
import type { TemplatePlace, TemplateProblem } from '../modules/templates/templates.ts';

const PLACES: Record<TemplatePlace, string> = {
  name: 'template name',
  subject: 'subject',
  heading: 'heading',
  text: 'text',
  buttonLabel: 'button label',
  buttonUrl: 'button address',
  firstName: 'text for a missing first name',
  lastName: 'text for a missing last name',
  fullName: 'text for a missing full name',
};

/** Explains why a template was not saved. */
export function TemplateProblems({ problems }: { problems: TemplateProblem[] }) {
  return (
    <div role="alert" className="error">
      <p>Nothing was saved. Please correct this first:</p>
      <ul>
        {problems.map(explain).map((sentence) => (
          <li key={sentence}>{sentence}</li>
        ))}
      </ul>
    </div>
  );
}

export function explain(problem: TemplateProblem): string {
  switch (problem.kind) {
    case 'empty':
      return `The ${PLACES[problem.place]} is empty.`;
    case 'too-long':
      return `The ${PLACES[problem.place]} is too long. It can have up to ${problem.limit.toLocaleString('en-US')} characters.`;
    case 'unknown':
      return `The ${PLACES[problem.place]} has the unknown field "${problem.text}". Only {{firstName}}, {{lastName}} and {{fullName}} can be filled in.`;
    case 'unfinished':
      return `The ${PLACES[problem.place]} has the unfinished field "${problem.text}". A field needs two braces on both sides, such as {{firstName}}.`;
    case 'field-in-fallback':
      return `The ${PLACES[problem.place]} cannot contain a field such as {{firstName}}. Use ordinary words.`;
    case 'no-description':
      return `Picture ${problem.picture} has no description.`;
    case 'long-description':
      return `The description of picture ${problem.picture} is too long. It can have up to ${MAX_DESCRIPTION} characters.`;
    case 'field-in-description':
      return `The description of picture ${problem.picture} cannot contain a field such as {{firstName}}. Use ordinary words.`;
    case 'no-button-address':
      return 'The button has a label but no address. Fill in both, or leave both empty.';
    case 'no-button-label':
      return 'The button has an address but no label. Fill in both, or leave both empty.';
    case 'invalid-address':
      return 'The button address must start with "https://" and cannot have spaces, quotes or braces. It should look like https://example.com/sale.';
  }
}
