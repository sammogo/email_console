import { describe, expect, it, vi } from 'vitest';
import { buildEmail } from '../../modules/sending/build-email.ts';
import { EMPTY_TEMPLATE } from '../../modules/templates/templates.ts';
import { FakeAppsScript } from '../fakes/fake-apps-script.ts';
import { connectJob } from './connect-job.ts';
import { appsScript } from './globals.ts';

const connectWith = (properties: Record<string, string>) => {
  const apps = new FakeAppsScript();
  apps.properties = { ...apps.properties, ...properties };
  return { apps, connect: () => connectJob(apps) };
};

describe('connectJob', () => {
  it('EC-026, AC-1: connects to the project in the script properties', () => {
    const { apps, connect } = connectWith({ PROJECT_ID: ' demo-other-shop ' });
    const { database, gmail } = connect();
    database.find({ collection: 'campaigns', field: 'status', is: 'running', limit: 1 });
    expect(apps.requests.map(({ url }) => url)).toEqual([
      'https://firestore.googleapis.com/v1/projects/demo-other-shop/databases/(default)/documents:runQuery',
    ]);
    expect(gmail.emailsLeft()).toBe(100);
  });

  it.each([
    'https://shop.example.com',
    'https://shop.example.com/',
    ' https://Shop.example.com ',
    'https://demo-example-shop.web.test',
  ])('EC-026: accepts the site address "%s", and so does the email', (typed) => {
    const { siteAddress } = connectWith({ SITE_URL: typed }).connect();
    expect(siteAddress).toBe(typed.trim().toLowerCase());
    const result = buildEmail({
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'Hi' },
      pictures: [],
      customer: { email: 'ana@example.com', firstName: 'Ana', lastName: '', linkCode: 'code1' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      siteAddress,
    });
    expect(result.status).toBe('built');
  });

  it.each([
    'http://shop.example.com',
    'http://127.0.0.1',
    'https://127.0.0.1',
    // Other ways to write this computer.
    'https://2130706433',
    'https://0x7f000001',
    'https://127.1',
    'https://0x7f.0.0.0x1',
    'https://127.0.0.1.',
    'https://[::1]',
    'https://shop example.com',
    'https://localhost',
    'https://shop.localhost',
    'https://shop.localhost/',
    'https://shop.example.com/page',
    'https://shop.example.com?a',
    'https://ana@shop.example.com',
    'shop.example.com',
    'see https://shop.example.com',
  ])('EC-026: refuses the site address "%s"', (typed) => {
    expect(connectWith({ SITE_URL: typed }).connect).toThrow(
      expect.objectContaining({ problem: 'invalid-site-url' }),
    );
  });

  it.each([
    ['PROJECT_ID', '', 'no-project-id'],
    ['PROJECT_ID', '../other', 'invalid-project-id'],
    ['PROJECT_ID', 'shop/x', 'invalid-project-id'],
    ['SITE_URL', '  ', 'no-site-url'],
  ])('EC-026, AC-4: refuses %s "%s"', (name, value, problem) => {
    expect(connectWith({ [name]: value }).connect).toThrow(expect.objectContaining({ problem }));
  });
});

describe('appsScript', () => {
  it('EC-026: takes the services of Google', () => {
    const apps = new FakeAppsScript();
    const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
    const { Session, Utilities } = apps;
    const services = {
      ...{ UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp, Session, Utilities },
    };
    for (const [name, service] of Object.entries(services)) vi.stubGlobal(name, service);
    expect(appsScript()).toEqual(services);
    vi.unstubAllGlobals();
  });
});
