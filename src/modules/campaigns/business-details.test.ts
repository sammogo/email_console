import { describe, expect, it } from 'vitest';
import { FakeBusiness } from '../../adapters/fakes/fake-business.ts';
import { checkDetails, footerText, saveDetails } from './business-details.ts';

const complete = {
  name: 'Sunny Shop',
  address: '1 Example Street\nSampletown',
  email: 'shop@example.com',
  phone: '555 0100',
};

describe('EC-015 AC-2: the completeness check', () => {
  it.each([
    ['everything', {}],
    ['only an email address', { phone: '' }],
    ['only a phone number', { email: '' }],
  ])('is complete with %s as contact', (_name, change) => {
    expect(checkDetails({ ...complete, ...change })).toEqual({ status: 'complete' });
  });

  it.each([
    [{ name: '' }, ['name']],
    [{ name: ' \t' }, ['name']],
    [{ address: '' }, ['address']],
    [{ address: ' \n ' }, ['address']],
    [{ email: '', phone: '' }, ['contact']],
    [{ email: ' ', phone: ' ' }, ['contact']],
    [{ name: '', email: '', phone: '' }, ['name', 'contact']],
    [{ name: '', address: '', email: '', phone: '' }, ['name', 'address', 'contact']],
  ])('lists every missing part of %j', (change, missing) => {
    expect(checkDetails({ ...complete, ...change })).toEqual({ status: 'incomplete', missing });
  });
});

describe('EC-015: saving', () => {
  const save = async (change: Partial<typeof complete>) => {
    const business = new FakeBusiness();
    const result = await saveDetails({ business }, { ...complete, ...change });
    return { result, stored: await business.get() };
  };
  const nothing = { name: '', address: '', email: '', phone: '' };

  it('saves without the spaces around each text, and keeps capitals and line breaks', async () => {
    const typed = {
      name: ' Sunny Shop ',
      address: '\n1 Example Street\n\nSampletown ',
      email: ' Shop@Example.com ',
      phone: ' 555 0100 ',
    };
    const details = {
      name: 'Sunny Shop',
      address: '1 Example Street\n\nSampletown',
      email: 'Shop@Example.com',
      phone: '555 0100',
    };
    expect(await save(typed)).toEqual({ result: { status: 'saved', details }, stored: details });
  });

  it.each(['shop', 'shop@example', 'shop @example.com', 'a@example.com, b@example.com'])(
    'AC-6: refuses the contact email "%s", also with a phone number',
    async (email) => {
      expect(await save({ email })).toEqual({
        result: { status: 'invalid-email' },
        stored: nothing,
      });
    },
  );

  it('saves incomplete details', async () => {
    const details = { ...nothing, name: 'Sunny Shop' };
    expect(await save(details)).toEqual({ result: { status: 'saved', details }, stored: details });
  });

  it.each([
    ['name', 100],
    ['address', 500],
    ['phone', 50],
  ])('accepts a %s of at most %i characters', async (field, limit) => {
    const longest = { ...complete, [field]: 'a'.repeat(limit) };
    expect((await save(longest)).stored).toEqual(longest);
    expect(await save({ [field]: 'a'.repeat(limit + 1) })).toEqual({
      result: { status: `${field}-too-long` },
      stored: nothing,
    });
  });
});

describe('EC-015 AC-4: the footer', () => {
  it('has each text on its own line, and keeps line breaks and HTML characters', () => {
    const address = '<b>1 Example Street</b> & Co\n\nSampletown';
    expect(footerText({ ...complete, address })).toBe(
      'Sunny Shop\n<b>1 Example Street</b> & Co\n\nSampletown\nshop@example.com\n555 0100',
    );
  });

  it('leaves no empty line for a blank text', () => {
    expect(footerText({ ...complete, name: ' Sunny Shop ', email: ' ' })).toBe(
      'Sunny Shop\n1 Example Street\nSampletown\n555 0100',
    );
    expect(footerText({ name: '', address: ' ', email: '', phone: '' })).toBe('');
  });
});
