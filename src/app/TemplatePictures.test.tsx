// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { Panel } from './Panel.tsx';

const ID = 'a'.repeat(32);
const NEW_ID = '01'.repeat(16);
const OPEN = `#/templates/${ID}`;
const spring = { ...EMPTY_TEMPLATE, name: 'Spring news', subject: 'Hello', text: 'Hi' };
const rose: TemplatePicture = {
  data: new Uint8Array([1, 2, 3]),
  type: 'image/jpeg',
  width: 100,
  height: 50,
  alt: 'A rose',
  position: 'above',
};
const tulips: TemplatePicture = { ...rose, data: new Uint8Array([4]), alt: 'Red tulips' };
/** What the fake makes of photo(). */
const added: TemplatePicture = {
  data: new Uint8Array(1000).fill(9),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: 'New shoes',
  position: 'above',
};

beforeEach(() => {
  // jsdom does not have these two functions of the browser.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(cleanup);

const open = async (...pictures: TemplatePicture[]) => {
  const services = fakeServices();
  await createTemplate(services, ID, spring, pictures);
  window.history.replaceState(null, '', `/${OPEN}`);
  render(<Panel address="owner@example.com" services={services} />);
  await screen.findByRole('button', { name: 'Save' });
  return services;
};
type Opened = Awaited<ReturnType<typeof open>>;
const saved = async ({ templates }: Opened, id = ID) =>
  (await templates.getWithPictures(id))?.pictures;

const user = userEvent.setup({ applyAccept: false });
const photo = (content: BlobPart = new Uint8Array([0xff, 0xd8, 0xff, 9])) =>
  new File([content], 'photo.jpg', { type: 'image/jpeg' });
const DESCRIPTION = 'What the new picture shows';
const box = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const place = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name });
const fileField = () => screen.getByLabelText<HTMLInputElement>(/^New picture \(/);
const press = (name: string) => user.click(screen.getByRole('button', { name }));
const choose = (file = photo()) => user.upload(fileField(), file);
const describeIt = (text = 'New shoes') => user.type(box(DESCRIPTION), text);
const alert = () => screen.getByRole('alert').textContent;
const shown = () => screen.queryAllByRole<HTMLImageElement>('img').map(({ alt }) => alt);
/** Tries to leave, and tells whether the panel asks first. */
const asks = async () => {
  await user.click(screen.getByRole('link', { name: 'Customers' }));
  const question = screen.queryByRole('dialog', { name: 'Discard your changes?' });
  if (question) await user.click(within(question).getByRole('button', { name: 'Keep editing' }));
  return question !== null;
};
/** Makes the drawing wait, and returns what lets it finish. */
const holdDrawing = ({ pictures }: Opened) => {
  const drawing = Promise.withResolvers<void>();
  pictures.waitFor = drawing.promise;
  return () =>
    act(async () => {
      drawing.resolve();
      // Time for everything that follows.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
};

describe('EC-040 AC-1: adding', () => {
  it('shows and saves a new picture with its description and place', async () => {
    const services = await open(rose);
    await choose();
    await describeIt();
    await user.selectOptions(place('Place of the new picture'), 'Below the text');
    await press('Add picture');
    expect(shown()).toEqual(['A rose', 'New shoes']);
    // Everything is ready for another picture.
    expect(fileField().files).toHaveLength(0);
    expect(box(DESCRIPTION).value).toBe('');
    expect(place('Place of the new picture').value).toBe('above');
    expect(screen.queryByRole('button', { name: 'Do not add' })).toBeNull();
    expect(await saved(services)).toEqual([rose]);
    await press('Save');
    expect(window.location.hash).toBe('#/templates');
    expect(await saved(services)).toEqual([rose, { ...added, position: 'below' }]);
  });

  it('shows the saved pictures themselves', async () => {
    await open(rose, { ...tulips, position: 'below' });
    expect(screen.getAllByRole<HTMLImageElement>('img').map(({ src }) => src)).toEqual([
      'data:image/jpeg;base64,AQID',
      'data:image/jpeg;base64,BA==',
    ]);
    expect(box('Description of picture 2').value).toBe('Red tulips');
    expect(place('Place of picture 1').value).toBe('above');
    expect(place('Place of picture 2').value).toBe('below');
  });

  it('Enter in the description adds the picture and does not save the template', async () => {
    const services = await open();
    await choose();
    await describeIt('New shoes{Enter}');
    expect(shown()).toEqual(['New shoes']);
    expect(window.location.hash).toBe(OPEN);
    expect(await saved(services)).toEqual([]);
  });
});

describe('EC-040 AC-3, AC-4: refusing', () => {
  const ALLOWED = 'Allowed are JPEG, PNG and WebP pictures that do not move.';

  it.each([
    ['<svg/>', `This file cannot be used. ${ALLOWED}`],
    ['GIF89a', `Animated pictures cannot be used. ${ALLOWED}`],
    [
      '\0\0\0\x18ftypheic',
      'This picture cannot be opened. It may be damaged, or in a format that only some phones use. Save it as JPEG and choose that file.',
    ],
  ])('explains why "%s" cannot be used', async (content, message) => {
    const services = await open();
    await choose(photo(content));
    await describeIt();
    await press('Add picture');
    expect(alert()).toBe(message);
    expect(shown()).toEqual([]);
    expect(services.pictures.opened).toEqual([]);
    // The message is about the old file.
    await choose();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box(DESCRIPTION).value).toBe('New shoes');
  });

  it('asks for a picture and for a description, and keeps what is there', async () => {
    await open();
    await press('Add picture');
    expect(alert()).toBe('Choose a picture first.');
    await choose();
    await press('Add picture');
    expect(alert()).toBe('The picture has no description. Write what it shows.');
    await user.click(box(DESCRIPTION));
    await user.paste('a'.repeat(201));
    await press('Add picture');
    expect(alert()).toBe('The description is too long. It can have up to 200 characters.');
    await user.type(box(DESCRIPTION), '{Backspace}');
    await press('Add picture');
    expect(shown()).toEqual(['a'.repeat(200)]);
  });

  it('refuses a fourth picture and a file over 15 MB', async () => {
    await open(rose, tulips, rose);
    const large = photo();
    Object.defineProperty(large, 'size', { value: 15 * 1024 * 1024 + 1 });
    await choose(large);
    await describeIt();
    await press('Add picture');
    expect(alert()).toBe(
      'A template can have up to 3 pictures. Remove one before you add another.',
    );
    await press('Remove picture 2');
    await press('Add picture');
    expect(alert()).toBe('This file is larger than 15 MB. Choose a smaller picture.');
    expect(shown()).toEqual(['A rose', 'A rose']);
  });

  it('explains that a file could not be read, without its details', async () => {
    await open();
    const file = photo();
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('photo.jpg'));
    await choose(file);
    await describeIt();
    await press('Add picture');
    expect(alert()).toBe('This file could not be read. Choose it again.');
    await press('Do not add');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names a picture whose description was removed or is too long, and saves nothing', async () => {
    const services = await open(rose, tulips);
    await user.clear(box('Description of picture 1'));
    await user.click(box('Description of picture 2'));
    await user.paste('a'.repeat(200));
    await press('Save');
    const problems = within(screen.getByRole('alert')).getAllByRole('listitem');
    expect(problems.map(({ textContent }) => textContent)).toEqual([
      'Picture 1 has no description.',
      'The description of picture 2 is too long. It can have up to 200 characters.',
    ]);
    expect(await saved(services)).toEqual([rose, tulips]);
    await user.type(box('Description of picture 1'), 'R');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('EC-040 AC-6: changing and removing', () => {
  it('saves a new description and place, without the removed picture', async () => {
    const services = await open(rose, tulips);
    await press('Remove picture 1');
    expect(shown()).toEqual(['Red tulips']);
    await user.type(box('Description of picture 1'), '!');
    await user.selectOptions(place('Place of picture 1'), 'Below the text');
    expect(await saved(services)).toEqual([rose, tulips]);
    await press('Save');
    expect(await saved(services)).toEqual([{ ...tulips, alt: 'Red tulips!', position: 'below' }]);
  });
});

describe('EC-040: saving', () => {
  const change = async () => {
    await press('Remove picture 1');
    await choose();
    await describeIt();
    await press('Add picture');
  };

  it('keeps everything when saving fails, and leaves no extra pictures when it is repeated', async () => {
    const services = await open(rose, tulips);
    const { templates } = services;
    const realReplace = templates.replace.bind(templates);
    await change();
    templates.offline = true;
    await press('Save');
    expect(alert()).toContain('internet connection');
    expect(shown()).toEqual(['Red tulips', 'New shoes']);
    templates.offline = false;
    expect(await saved(services)).toEqual([rose, tulips]);

    // This time only the reply is lost.
    vi.spyOn(templates, 'replace').mockImplementationOnce(async (...content) => {
      await realReplace(...content);
      throw fakeError('unavailable');
    });
    await press('Save');
    await press('Remove picture 1');
    await press('Save');
    expect(await saved(services)).toEqual([added]);
    expect(await templates.list()).toHaveLength(1);
  });

  it('keeps the pictures when a deleted template is saved as a new one', async () => {
    const services = await open(rose, tulips);
    await change();
    await services.templates.remove(ID);
    await press('Save');
    expect(shown()).toEqual(['Red tulips', 'New shoes']);
    await press('Save as a new template');
    expect(await saved(services, NEW_ID)).toEqual([tulips, added]);
    expect(await services.templates.list()).toHaveLength(1);
  });

  it('does not save while a new picture is not added yet, and says so', async () => {
    const services = await open();
    await describeIt();
    await press('Save');
    expect(alert()).toBe(
      'Nothing was saved, because the new picture is not added yet. Press “Add picture” to use it, or “Do not add” to leave it out.',
    );
    expect(window.location.hash).toBe(OPEN);
    await press('Do not add');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box(DESCRIPTION).value).toBe('');
    await press('Save');
    expect(window.location.hash).toBe('#/templates');
    expect(await saved(services)).toEqual([]);
  });

  it('changes no picture while the template is being saved', async () => {
    const services = await open(rose);
    const saving = Promise.withResolvers<boolean>();
    const replace = vi.spyOn(services.templates, 'replace').mockReturnValue(saving.promise);
    await press('Save');
    await press('Remove picture 1');
    await press('Add picture');
    await user.type(box('Description of picture 1'), '!');
    await describeIt();
    expect(shown()).toEqual(['A rose']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box(DESCRIPTION).value).toBe('');
    expect(fileField().disabled).toBe(true);
    expect(place('Place of picture 1').disabled).toBe(true);
    expect(place('Place of the new picture').disabled).toBe(true);
    await act(async () => {
      saving.resolve(true);
      await saving.promise;
    });
    expect(replace).toHaveBeenCalledOnce();
  });
});

describe('EC-040: a slow picture', () => {
  it('is announced, cannot be added twice, and saving waits for it', async () => {
    const services = await open(rose);
    const finish = holdDrawing(services);
    const replace = vi.spyOn(services.templates, 'replace');
    await choose();
    await describeIt();
    await press('Add picture');
    expect(screen.getByRole('status').textContent).toBe('Preparing the picture…');
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save.getAttribute('aria-disabled')).toBe('true');
    await press('Add picture');
    await press('Save');
    await user.type(box('Subject'), '{Enter}');
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Do not add' })).toBeNull();
    // The other pictures can be changed meanwhile.
    await user.type(box('Description of picture 1'), '!');

    await finish();
    expect(screen.queryByRole('status')).toBeNull();
    expect(shown()).toEqual(['A rose!', 'New shoes']);
    await press('Save');
    expect(await saved(services)).toEqual([{ ...rose, alt: 'A rose!' }, added]);
  });

  it('is not added to another template', async () => {
    const services = await open(rose);
    const other = 'b'.repeat(32);
    await createTemplate(services, other, { ...spring, name: 'Summer news' });
    const finish = holdDrawing(services);
    await choose();
    await describeIt();
    await press('Add picture');
    window.history.replaceState(null, '', `/#/templates/${other}`);
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await press('Discard changes');
    await screen.findByDisplayValue('Summer news');
    await finish();
    expect(shown()).toEqual([]);
    expect(await asks()).toBe(false);
    expect(await saved(services, other)).toEqual([]);
    expect(await saved(services)).toEqual([rose]);
  });
});

describe('EC-040: the question before leaving', () => {
  it.each([
    [
      'an added picture',
      async () => {
        await choose();
        await describeIt();
        await press('Add picture');
      },
    ],
    ['a removed picture', () => press('Remove picture 1')],
    ['a changed description', () => user.type(box('Description of picture 1'), '!')],
    ['a moved picture', () => user.selectOptions(place('Place of picture 1'), 'below')],
    ['a chosen file', () => choose()],
    ['a typed description', () => describeIt()],
  ])('comes after %s', async (_name, change) => {
    await open(rose);
    await change();
    expect(await asks()).toBe(true);
  });

  it('comes when one picture took the place of another', async () => {
    await open(rose);
    await press('Remove picture 1');
    await choose();
    await describeIt('A rose');
    await press('Add picture');
    expect(shown()).toEqual(['A rose']);
    expect(await asks()).toBe(true);
  });

  it('does not come after a change was taken back', async () => {
    await open(rose);
    await user.type(box('Description of picture 1'), '!{Backspace}');
    await choose();
    await press('Do not add');
    expect(await asks()).toBe(false);
  });
});
