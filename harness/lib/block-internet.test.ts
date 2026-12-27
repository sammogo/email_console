import { createServer, type AddressInfo } from 'node:net';
import { Socket, connect } from 'node:net';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { blockInternet, isLocalHost, readHost } from './block-internet.ts';

let unblock: () => void;
beforeEach(() => {
  unblock = blockInternet();
});
afterEach(() => {
  unblock();
});

it.each([
  [[{ host: 'example.com', port: 80 }], 'example.com'],
  [[{ port: 80 }], 'localhost'],
  [[{ path: '/tmp/pipe' }], undefined],
  [[80, 'example.com'], 'example.com'],
  [[80], 'localhost'],
  [['/tmp/pipe'], undefined],
  [[[{ host: 'example.com', port: 80 }, null]], 'example.com'],
])('reads the host from %j', (args, host) => {
  expect(readHost(args)).toBe(host);
});

it('knows which hosts are local', () => {
  expect(['localhost', '127.0.0.1', '::1', '[::1]'].every(isLocalHost)).toBe(true);
  expect(isLocalHost('localhost.example.com')).toBe(false);
});

it('blocks direct connections and fetch', async () => {
  expect(() => connect(80, 'example.com')).toThrow('Tests must not contact "example.com".');
  await expect(fetch('https://example.com')).rejects.toThrow();
});

it('allows local connections', async () => {
  const server = createServer((socket) => socket.end('hello'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const text = await new Promise<string>((resolve) => {
    connect(port, '127.0.0.1').on('data', (data) => resolve(data.toString()));
  });
  server.close();
  expect(text).toBe('hello');
});

it('can be removed again', () => {
  const blocked = Object.getOwnPropertyDescriptor(Socket.prototype, 'connect')?.value as unknown;
  unblock();
  const restored = Object.getOwnPropertyDescriptor(Socket.prototype, 'connect')?.value as unknown;
  expect(restored).not.toBe(blocked);
});
