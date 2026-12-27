/** Stops tests from contacting anything outside this computer. */
import { Socket } from 'node:net';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function isLocalHost(host: string): boolean {
  return LOCAL.has(host);
}

/** Finds the host in the many ways Node lets code open a connection. */
export function readHost(args: readonly unknown[]): string | undefined {
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (typeof first === 'object' && first !== null) {
    const { path, host } = first as { path?: string; host?: string };
    return path ? undefined : (host ?? 'localhost');
  }
  if (typeof first === 'number') return typeof second === 'string' ? second : 'localhost';
  return undefined;
}

/** Returns a function that removes the block. */
export function blockInternet(): () => void {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the right socket below
  const original = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    const host = readHost(args);
    if (host !== undefined && !isLocalHost(host)) {
      throw new Error(`Tests must not contact "${host}". Use a fake or a local emulator.`);
    }
    return Reflect.apply(original as (...args: unknown[]) => Socket, this, args);
  };
  return () => {
    Socket.prototype.connect = original;
  };
}
