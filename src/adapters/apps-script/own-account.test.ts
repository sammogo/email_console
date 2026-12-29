import { describe, expect, it } from 'vitest';
import { customerId } from '../../modules/suppression/address.ts';
import { FakeAppsScript } from '../fakes/fake-apps-script.ts';
import { sha256 } from '../web-crypto.ts';
import { readOwnAccount } from './own-account.ts';

const readWith = (address: unknown) => {
  const apps = new FakeAppsScript();
  apps.ownAddress = address as string;
  return readOwnAccount(apps);
};

describe('EC-043 AC-1: the own account of the job', () => {
  it.each([
    'shop@example.com',
    ' Shop@Example.COM ',
    'ana+shop@example.com',
    "ana.o'neil_1@mail.my-shop.example.com",
    'news@shop.test',
  ])('has the same ID as in the panel for "%s"', async (address) => {
    const email = address.trim().toLowerCase();
    // The panel uses the SHA-256 of the browser.
    expect(readWith(address)).toEqual({ id: await customerId(address, sha256), email });
  });

  it('has an ID as every other program calculates it', () => {
    expect(readWith('Shop@example.com')!.id).toMatch(/^[0-9a-f]{64}$/);
    expect(readWith('Shop@example.com')).toEqual(readWith('shop@example.com'));
    expect(readWith('shop@example.com')!.id).not.toBe(readWith('shop@example.org')!.id);
  });
});

describe('EC-043 AC-2: an address that cannot be read', () => {
  it.each(['', '  ', 'shop', null, undefined])('is unknown when Google says "%s"', (address) => {
    expect(readWith(address)).toBeUndefined();
  });

  it.each(['élan@example.com', 'shop@exämple.com', 'sho p@example.com', '<b>shop</b>@example.com'])(
    'is unknown for "%s", which the panel would not accept as an address either',
    (address) => {
      expect(readWith(address)).toBeUndefined();
    },
  );

  it('is unknown when Google fails, instead of ending the job', () => {
    const fail = () => {
      throw new Error('You do not have permission to call Session.getEffectiveUser.');
    };
    const noSession = new FakeAppsScript();
    noSession.Session.getEffectiveUser = fail;
    expect(readOwnAccount(noSession)).toBeUndefined();
    const noDigest = new FakeAppsScript();
    noDigest.Utilities.computeDigest = fail;
    expect(readOwnAccount(noDigest)).toBeUndefined();
  });
});
