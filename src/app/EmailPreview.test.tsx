// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer, type Customer } from '../modules/contacts/customers.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { EmailPreview } from './EmailPreview.tsx';
import { Panel } from './Panel.tsx';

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

type Fakes = ReturnType<typeof fakeServices>;

const DETAILS = {
  name: 'Example Shop',
  address: '1 Main Street',
  email: 'shop@example.com',
  phone: '',
};
const template = {
  ...EMPTY_TEMPLATE,
  subject: 'News for {{firstName}}',
  text: 'Hi {{firstName}}, welcome',
};

/** Complete details, a chosen account that responds, and no customers. */
const ready = async (): Promise<Fakes> => {
  const services = fakeServices();
  await services.business.save(DETAILS);
  const lastRunAt = services.clock.now();
  services.senders.entries = [{ id: 's', email: 'sender@example.com', lastRunAt, emailsLeft: 9 }];
  services.senders.chosen = 's';
  return services;
};
const add = async (services: Fakes, firstName: string, email: string): Promise<Customer> => {
  const result = await addCustomer(services, { email, firstName, lastName: '' });
  services.clock.advanceMinutes(1);
  if (result.status !== 'added') throw new Error(result.status);
  return result.customer;
};
const rose: TemplatePicture = {
  data: new Uint8Array([1, 2, 3]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: 'A rose',
  position: 'above',
};
const open = (
  services: Fakes,
  content: Partial<typeof template> = {},
  pictures: TemplatePicture[] = [],
) =>
  render(
    <EmailPreview
      services={services}
      account="owner@example.com"
      template={{ ...template, ...content }}
      pictures={pictures}
    />,
  );
const frame = () => screen.findByTitle<HTMLIFrameElement>('Email preview');
const html = async () => (await frame()).getAttribute('srcdoc');
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const search = async (text: string) =>
  userEvent.type(await screen.findByRole('searchbox'), `${text}{Enter}`);
const choose = async (searched: string, name: string) => {
  await search(searched);
  await press(name);
};
/** The texts next to "From" and "Subject". */
const facts = () => screen.getAllByRole('definition').map(({ textContent }) => textContent);
const problems = () => screen.queryByRole('region', { name: 'Problems in this email' });

describe('EC-018: the customer', () => {
  it('AC-1: starts with the newest customer, reads only her, and shows the chosen one', async () => {
    const services = await ready();
    await add(services, 'Ana', 'ana@example.com');
    await add(services, 'Mia', 'mia@example.com');
    open(services);
    expect(await html()).toContain('Hi Mia, welcome');
    expect(screen.getByText('Shown for Mia mia@example.com')).toBeTruthy();
    expect(services.customers.reads).toBe(1);

    await choose('ana', 'Ana ana@example.com');
    expect(await html()).toContain('Hi Ana, welcome');
    expect(facts()).toEqual(['Example Shop <sender@example.com>', 'News for Ana']);
    expect(screen.getByText('Shown for Ana ana@example.com')).toBeTruthy();
    // The search ends, and the focus moves to the email.
    expect(screen.queryByRole('list', { name: 'Customers found' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Finished email' }));
  });

  it('AC-2: shows the fallback for a customer without a name', async () => {
    const services = await ready();
    await add(services, '', 'noname@example.com');
    await add(services, 'Mia', 'mia@example.com');
    open(services);
    await choose('noname', 'noname@example.com');
    expect(await html()).toContain('Hi there, welcome');
    expect(facts()[1]).toBe('News for there');
  });

  it('uses the made-up customer while there are none', async () => {
    open(await ready());
    expect(await html()).toContain('Hi Ana, welcome');
    expect(
      screen.getByText('There are no customers yet, so this is the made-up customer Ana Example.'),
    ).toBeTruthy();
  });

  it('says that the chosen customer was deleted, and can show another one', async () => {
    const services = await ready();
    const ana = await add(services, 'Ana', 'ana@example.com');
    await add(services, 'Mia', 'mia@example.com');
    open(services);
    await search('ana');
    await services.customers.remove(ana);
    await press('Ana ana@example.com');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This customer was deleted or has another address now. Please search again.',
    );
    expect(screen.queryByTitle('Email preview')).toBeNull();
    await choose('mia', 'Mia mia@example.com');
    expect(await html()).toContain('Hi Mia, welcome');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores a slow answer for a customer who was chosen earlier', async () => {
    const services = await ready();
    const ana = await add(services, 'Ana', 'ana@example.com');
    await add(services, 'Mia', 'mia@example.com');
    open(services);
    const slow = Promise.withResolvers<Customer | undefined>();
    vi.spyOn(services.customers, 'get').mockReturnValueOnce(slow.promise);
    await choose('ana', 'Ana ana@example.com');
    expect(screen.getByText('Loading…')).toBeTruthy();
    await choose('mia', 'Mia mia@example.com');
    expect(await html()).toContain('Hi Mia, welcome');
    await act(async () => {
      slow.resolve(ana);
      await slow.promise;
    });
    expect(await html()).toContain('Hi Mia, welcome');
  });

  it('can try again when the details or the customer could not be read', async () => {
    const services = await ready();
    services.business.offline = true;
    services.customers.offline = true;
    open(services);
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    services.business.offline = false;
    await press('Try again');
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    services.customers.offline = false;
    await press('Try again');
    expect(await html()).toContain('Hi Ana, welcome');
  });
});

describe('EC-018: the sender and what is missing', () => {
  it('AC-3: shows the sender, the business details and the unsubscribe link', async () => {
    open(await ready());
    expect(await html()).toContain(
      'Example Shop<br>1 Main Street<br>shop@example.com<br><a role="link" aria-disabled="true">Unsubscribe</a>',
    );
    expect(facts()[0]).toBe('Example Shop <sender@example.com>');
    expect(problems()).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('AC-4: lists the missing details with a link to Settings, and still shows the text', async () => {
    const services = await ready();
    await services.business.save({ name: 'Example Shop', address: '', email: '', phone: '' });
    open(services);
    expect(await html()).toContain('Hi Ana, welcome');
    const missing = within(problems()!).getByText('Mailing address').closest('ul')!;
    expect([...missing.children].map(({ textContent }) => textContent)).toEqual([
      'Mailing address',
      'Contact email address or phone number',
    ]);
    const link = screen.getByRole('link', { name: 'Business details in Settings' });
    expect(link.getAttribute('href')).toBe('#/settings');
  });

  it('names every other problem in plain words', async () => {
    const services = await ready();
    services.siteAddress = 'http://192.0.2.1';
    const damaged = {
      ...(await add(services, 'Mia', 'mia@example.com')),
      email: 'm',
      linkCode: '',
    };
    vi.spyOn(services.customers, 'list').mockResolvedValue([damaged]);
    open(services, { subject: '', text: '', buttonLabel: 'Shop' });
    await frame();
    expect(
      within(problems()!)
        .getAllByRole('listitem')
        .map(({ textContent }) => textContent),
    ).toEqual([
      'The email address of this customer is not correct.',
      'The unsubscribe link of this customer is damaged.',
      'The unsubscribe link cannot work at the web address where the Email Console is open now.',
      'The subject is empty.',
      'The text is empty.',
      'The button is not shown, because its address is missing or not correct. It should look like https://example.com/sale.',
    ]);
  });

  it.each([
    ['none is chosen', undefined, 'sender@example.com', /^No sending account chosenNo sending/],
    [
      'the chosen one is not connected',
      'other',
      'sender@example.com',
      /^Example Shop <unknown address>The chosen sending account is not connected/,
    ],
    [
      'the chosen one does not respond',
      's',
      'sender@example.com',
      /^Example Shop <sender@example.com>The chosen sending account is not responding/,
    ],
    [
      'its entry is damaged',
      's',
      '',
      /^Example Shop <unknown address>The chosen sending account is not responding/,
    ],
  ])('explains the sending account when %s', async (_, chosen, email, expected) => {
    const services = await ready();
    services.senders.chosen = chosen;
    services.senders.entries = [{ id: 's', email, lastRunAt: undefined, emailsLeft: undefined }];
    open(services);
    await frame();
    expect(facts()[0]).toMatch(expected);
    const link = screen.getByRole('link', { name: 'Sending account in Settings' });
    expect(link.getAttribute('href')).toBe('#/settings');
  });
});

describe('EC-018: the frame', () => {
  it('AC-5: allows no scripts, forms, windows or navigation', async () => {
    open(await ready());
    expect((await frame()).getAttribute('sandbox')).toBe('allow-same-origin');
    expect(await html()).not.toContain('href');
  });

  it('AC-7: is 375 or 600 pixels wide and as high as the email', async () => {
    open(await ready());
    const shown = await frame();
    const area = shown.parentElement!;
    const measure = vi.spyOn(shown.contentDocument!.documentElement, 'getBoundingClientRect');
    measure.mockReturnValue(new DOMRect(0, 0, 375, 480.2));
    fireEvent.load(shown);
    expect([area.style.width, area.style.height]).toEqual(['375px', '481px']);

    measure.mockReturnValue(new DOMRect(0, 0, 600, 300));
    await userEvent.click(screen.getByRole('radio', { name: 'Computer' }));
    expect([area.style.width, area.style.height]).toEqual(['600px', '300px']);
    await userEvent.click(screen.getByRole('radio', { name: 'Phone' }));
    expect(area.style.width).toBe('375px');
  });
});

describe('EC-041: the pictures', () => {
  /** The address and description of every picture in the email. */
  const images = async () =>
    [...(await html())!.matchAll(/<img src="([^"]*)" alt="([^"]*)"/g)].map(([, src, alt]) => [
      src,
      alt,
    ]);

  it('AC-6: are inside the frame, so that nothing is loaded from the internet', async () => {
    const tulips = { ...rose, data: new Uint8Array([4]), alt: 'Tulips' };
    open(await ready(), { text: '<img src="cid:picture1" https://example.com/a.jpg' }, [
      rose,
      { ...tulips, position: 'below' },
    ]);
    expect(await images()).toEqual([
      ['data:image/jpeg;base64,AQID', 'A rose'],
      ['data:image/jpeg;base64,BA==', 'Tulips'],
    ]);
    // What the owner typed stays text.
    expect(await html()).toContain('&lt;img src=&quot;cid:picture1&quot;');
    expect(problems()).toBeNull();
  });

  it('names every picture that prevents sending', async () => {
    open(await ready(), {}, [
      { ...rose, data: new Uint8Array() },
      { ...rose, alt: '' },
      { ...rose, alt: 'For {{firstName}}' },
    ]);
    expect(await images()).toEqual([
      ['data:image/jpeg;base64,AQID', '[Description]'],
      ['data:image/jpeg;base64,AQID', '[Description]'],
    ]);
    expect(
      within(problems()!)
        .getAllByRole('listitem')
        .map(({ textContent }) => textContent),
    ).toEqual([
      'Picture 1 is not shown, because it is missing or empty. Remove it and add it again.',
      'Picture 2 has no description.',
      'The description of picture 3 cannot contain a field such as {{firstName}}. Use ordinary words.',
    ]);
  });

  it('shows unsaved pictures of the editor', async () => {
    const services = await ready();
    const id = 'a'.repeat(32);
    await createTemplate(services, id, { ...template, name: 'Spring' }, [rose]);
    window.history.replaceState(null, '', `/#/templates/${id}`);
    render(<Panel address="owner@example.com" services={services} />);
    await userEvent.upload(
      await screen.findByLabelText(/^New picture \(/),
      new File([new Uint8Array([0xff, 0xd8, 0xff, 9])], 'photo.jpg', { type: 'image/jpeg' }),
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: 'What the new picture shows' }),
      'New shoes',
    );
    await press('Add picture');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Description of picture 1' }),
      ' in a vase',
    );
    await press('Preview');
    expect((await images()).map(([, alt]) => alt)).toEqual(['A rose in a vase', 'New shoes']);
    expect((await services.templates.getWithPictures(id))!.pictures).toEqual([rose]);
  });
});

describe('EC-018: in the editor', () => {
  const ADDRESS = `#/templates/${'a'.repeat(32)}`;
  const text = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text' });
  const question = () => screen.queryByRole('dialog', { name: 'Discard your changes?' });
  const openEditor = async (services: Fakes) => {
    await createTemplate(services, 'a'.repeat(32), { ...template, name: 'Spring' });
    window.history.replaceState(null, '', `/${ADDRESS}`);
    render(<Panel address="owner@example.com" services={services} />);
    await screen.findByRole('button', { name: 'Save' });
  };
  const closeTab = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented ? 'warns' : 'closes';
  };

  it('AC-6: shows the changed text, and closing it keeps everything as it was', async () => {
    const services = await ready();
    await openEditor(services);
    await userEvent.type(text(), ' back');
    await press('Preview');
    expect(await html()).toContain('Hi Ana, welcome back');
    const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Preview' });
    expect(dialog.open).toBe(true);
    await search('nobody');
    await press('Close preview');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(text().value).toBe('Hi {{firstName}}, welcome back');
    expect(closeTab()).toBe('warns');
    expect((await services.templates.get('a'.repeat(32)))!.text).toBe(template.text);
  });

  it('does not make an unchanged template count as changed', async () => {
    await openEditor(await ready());
    await press('Preview');
    await frame();
    expect(closeTab()).toBe('closes');
    await press('Close preview');
    expect(closeTab()).toBe('closes');
  });

  it('AC-4: asks before a link to Settings loses unsaved changes', async () => {
    const services = await ready();
    services.senders.chosen = undefined;
    await openEditor(services);
    await userEvent.type(text(), '!');
    await press('Preview');
    await frame();
    const follow = () =>
      userEvent.click(screen.getByRole('link', { name: 'Sending account in Settings' }));
    await follow();
    expect(question()).toBeTruthy();
    await press('Keep editing');
    expect(screen.getByRole('dialog', { name: 'Preview' })).toBeTruthy();
    expect(text().value).toBe('Hi {{firstName}}, welcome!');

    await follow();
    await press('Discard changes');
    expect(window.location.hash).toBe('#/settings');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
