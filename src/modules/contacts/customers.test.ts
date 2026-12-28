import { describe, expect, it } from 'vitest';
import { FakeCustomers } from '../../adapters/fakes/fake-customers.ts';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { addCustomer, fullName } from './customers.ts';

const ANA = { email: ' Ana@Example.COM ', firstName: ' Ana ', lastName: 'Lopez' };

describe('adding a customer', () => {
  it('EC-004 AC-5: saves her and her unsubscribe link in one step', async () => {
    const services = fakeServices();
    const id = await services.sha256('ana@example.com');
    const customer = {
      id,
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: 'Lopez',
      linkCode: '01'.repeat(16),
      createdAt: services.clock.now(),
    };
    expect(await addCustomer(services, ANA)).toEqual({ status: 'added', customer });
    expect(await services.customers.get(id)).toEqual(customer);
    expect([...services.customers.links]).toEqual([['01'.repeat(16), [id]]]);
  });

  it('EC-004 AC-5: gives every customer another code', async () => {
    const services = fakeServices();
    await addCustomer(services, ANA);
    await addCustomer(services, { ...ANA, email: 'mia@example.com' });
    expect([...services.customers.links.keys()]).toEqual(['01'.repeat(16), '02'.repeat(16)]);
  });

  it('EC-004 AC-6: keeps the first customer when the address is taken', async () => {
    const services = fakeServices();
    await addCustomer(services, ANA);
    const id = await services.sha256('ana@example.com');
    const second = { email: 'ANA@example.com', firstName: 'Other', lastName: '' };
    expect(await addCustomer(services, second)).toEqual({ status: 'exists', id });
    expect(await services.customers.count()).toBe(1);
    expect((await services.customers.get(id))?.firstName).toBe('Ana');
    expect(services.customers.links.size).toBe(1);
  });

  it('needs only the address', async () => {
    const result = await addCustomer(fakeServices(), { ...ANA, firstName: ' ', lastName: '' });
    expect(result).toMatchObject({ status: 'added', customer: { firstName: '', lastName: '' } });
  });

  it('keeps accents, apostrophes and HTML characters', async () => {
    const names = { firstName: 'Zoë <b>', lastName: "O'Neil & Söhne" };
    const result = await addCustomer(fakeServices(), { ...ANA, ...names });
    expect(result).toMatchObject({ status: 'added', customer: names });
  });

  it('EC-004 AC-2: saves nothing for an invalid address', async () => {
    const services = fakeServices();
    const result = await addCustomer(services, { ...ANA, email: 'ana@example' });
    expect(result).toEqual({ status: 'invalid-address' });
    expect(await services.customers.count()).toBe(0);
  });

  it.each(['firstName', 'lastName'])('accepts up to 100 characters as %s', async (field) => {
    const services = fakeServices();
    const tooLong = await addCustomer(services, { ...ANA, [field]: 'a'.repeat(101) });
    expect(tooLong).toEqual({ status: 'name-too-long' });
    expect(await services.customers.count()).toBe(0);
    const longest = await addCustomer(services, { ...ANA, [field]: 'a'.repeat(100) });
    expect(longest.status).toBe('added');
  });
});

it.each([
  ['Ana', 'Lopez', 'Ana Lopez'],
  ['Ana', '', 'Ana'],
  ['', 'Lopez', 'Lopez'],
  ['', '', ''],
])('joins the names "%s" and "%s"', (firstName, lastName, expected) => {
  expect(fullName({ firstName, lastName })).toBe(expected);
});

it('the fake store refuses everything without a connection', async () => {
  const store = new FakeCustomers();
  store.offline = true;
  const offline = { code: 'unavailable' };
  await expect(store.count()).rejects.toMatchObject(offline);
  await expect(store.list(50)).rejects.toMatchObject(offline);
  await expect(store.get('one')).rejects.toMatchObject(offline);
  await expect(addCustomer({ ...fakeServices(), customers: store }, ANA)).rejects.toMatchObject(
    offline,
  );
});
