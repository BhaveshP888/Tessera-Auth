import { describe, expect, it } from 'bun:test';
import { InMemorySyncNotifier } from '../src/sync/notifier.js';
import { parseSyncSseEventSeq } from '@tessera/core';

describe('Realtime Sync Notifier & SSE parsing', () => {
  it('delivers seq notifications only to subscribers of the matching user and cleans up', () => {
    const notifier = new InMemorySyncNotifier();
    const userAEvents: number[] = [];
    const userBEvents: number[] = [];

    const unsubA = notifier.subscribe('user-a', (seq) => userAEvents.push(seq));
    const unsubB = notifier.subscribe('user-b', (seq) => userBEvents.push(seq));

    expect(notifier.getActiveConnectionCount('user-a')).toBe(1);
    expect(notifier.getActiveConnectionCount('user-b')).toBe(1);

    notifier.publish('user-a', 7);
    notifier.publish('user-a', 12);
    notifier.publish('user-b', 3);

    expect(userAEvents).toEqual([7, 12]);
    expect(userBEvents).toEqual([3]);

    // Unsubscribing is idempotent and stops further delivery.
    unsubA();
    unsubA();
    notifier.publish('user-a', 99);
    expect(userAEvents).toEqual([7, 12]);
    expect(notifier.getActiveConnectionCount('user-a')).toBe(0);

    unsubB();
    notifier.closeAll();
    expect(notifier.getActiveConnectionCount('user-b')).toBe(0);
  });

  it('isolates throwing subscribers so other devices still receive seq hints', () => {
    const notifier = new InMemorySyncNotifier();
    const received: number[] = [];

    notifier.subscribe('user-x', () => {
      throw new Error('broken socket');
    });
    notifier.subscribe('user-x', (seq) => received.push(seq));

    notifier.publish('user-x', 42);
    expect(received).toEqual([42]);
    notifier.closeAll();
  });

  it('parses SSE data frames and ignores keepalive comments and malformed payloads', () => {
    expect(parseSyncSseEventSeq(': connected')).toBeNull();
    expect(parseSyncSseEventSeq(': keepalive')).toBeNull();
    expect(parseSyncSseEventSeq('id: 5\ndata: {"seq":5}')).toBe(5);
    expect(parseSyncSseEventSeq('id: 9\r\ndata: {"seq": 9}\r\n')).toBe(9);
    expect(parseSyncSseEventSeq('data: not-json')).toBeNull();
    expect(parseSyncSseEventSeq('data: {"seq":-1}')).toBeNull();
  });
});
