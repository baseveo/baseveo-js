import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthEvent, SessionStorage } from './auth.js';
import { createClient } from './client.js';
import type { Fetch } from './http.js';
import { sessionBody, userBody } from './test-support/fake-fetch.js';

const later = Date.now() / 1000 + 900;
const alice = sessionBody('alice-token', 'alice-refresh', later);
const renewed = sessionBody('renewed-token', 'renewed-refresh', later);
const bob = {
  ...sessionBody('bob-token', 'bob-refresh', later),
  user: userBody({ id: 'bob-id', email: 'bob@example.com' }),
};
const credentials = { email: 'alice@example.com', password: 'correct horse' };

/** BroadcastChannels whose messages wait until the test delivers them, in the order it wants. */
class HeldChannel {
  static open: HeldChannel[] = [];
  static posted: { from: HeldChannel; data: unknown }[] = [];
  readonly #listeners: ((event: { data: unknown }) => void)[] = [];

  constructor(readonly name: string) {
    HeldChannel.open.push(this);
  }
  addEventListener(_type: string, listener: (event: { data: unknown }) => void) {
    this.#listeners.push(listener);
  }
  postMessage(data: unknown) {
    HeldChannel.posted.push({ from: this, data });
  }

  static async deliver(messages = HeldChannel.posted.splice(0)) {
    for (const { from, data } of messages) {
      for (const channel of HeldChannel.open) {
        if (channel !== from && channel.name === from.name) {
          channel.#listeners.forEach((listener) => {
            listener({ data });
          });
        }
      }
    }
    await settled();
  }
}

/** Lets everything that needs neither the network nor a timer finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A storage that answers later, as IndexedDB does, shared by the tabs. */
function sharedStorage(session?: object) {
  const items = new Map<string, string>();
  if (session !== undefined) {
    items.set('session', JSON.stringify(session));
  }
  const storage: SessionStorage = {
    getItem: async (key) => Promise.resolve(items.get(key) ?? null),
    setItem: async (key, value) => {
      await Promise.resolve();
      items.set(key, value);
    },
    removeItem: async (key) => {
      await Promise.resolve();
      items.delete(key);
    },
  };
  const token = () =>
    (JSON.parse(items.get('session') ?? 'null') as { access_token: string } | null)?.access_token;
  return { storage, token };
}

/** A server whose answers the test gives, by path; a sign-out always succeeds. */
function heldServer() {
  const waiting: ((response: Response) => void)[] = [];
  const fetch: Fetch = (input) =>
    input.includes('/logout')
      ? Promise.resolve(new Response(null, { status: 204 }))
      : new Promise((resolve) => waiting.push(resolve));
  return {
    fetch,
    async answer(status: number, body: object) {
      await vi.waitFor(() => {
        expect(waiting).not.toHaveLength(0);
      });
      waiting.shift()?.(Response.json(body, { status }));
      await settled();
    },
  };
}

function openTab(storage: SessionStorage) {
  const server = heldServer();
  const client = createClient({
    url: 'https://demo.example.test',
    apiKey: 'public-key',
    fetch: server.fetch,
    storage,
    storageKey: 'session',
  });
  const events: [AuthEvent, string | undefined][] = [];
  client.auth.onAuthStateChange((event, session) => events.push([event, session?.user.id]));
  return { auth: client.auth, server, events };
}

beforeEach(() => {
  HeldChannel.open = [];
  HeldChannel.posted = [];
  vi.stubGlobal('document', {});
  vi.stubGlobal('BroadcastChannel', HeldChannel);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a session shared by tabs', () => {
  it('follows a sign-in, a renewal and a sign-out, without telling them again', async () => {
    const { storage } = sharedStorage();
    const [first, second] = [openTab(storage), openTab(storage)];
    await second.auth.getSession();

    const signIn = first.auth.signInWithPassword(credentials);
    await first.server.answer(200, alice);
    await signIn;
    await HeldChannel.deliver();
    const renewal = first.auth.refreshSession();
    await first.server.answer(200, renewed);
    await renewal;
    await HeldChannel.deliver();
    expect((await second.auth.getSession()).data?.access_token).toBe('renewed-token');
    await first.auth.signOut();
    await HeldChannel.deliver();

    expect(second.events).toEqual([
      ['SIGNED_IN', 'alice-id'],
      ['TOKEN_REFRESHED', 'alice-id'],
      ['SIGNED_OUT', undefined],
    ]);
    expect(HeldChannel.posted).toEqual([]);
    expect(first.events).toHaveLength(3);
  });

  it('tells the event alone, never the session', async () => {
    const { storage } = sharedStorage();
    const tab = openTab(storage);

    const signIn = tab.auth.signInWithPassword(credentials);
    await tab.server.answer(200, alice);
    await signIn;

    expect(HeldChannel.posted.map(({ data }) => data)).toEqual(['SIGNED_IN']);
  });

  it('tells a tab that had not read the session yet', async () => {
    const { storage } = sharedStorage(alice);
    const [first, second] = [openTab(storage), openTab(storage)];

    await first.auth.signOut();
    await HeldChannel.deliver();

    expect(second.events).toEqual([['SIGNED_OUT', undefined]]);
  });

  it('ends on the stored session when messages come out of order', async () => {
    const { storage } = sharedStorage(alice);
    const [first, second] = [openTab(storage), openTab(storage)];
    await second.auth.getSession();

    await first.auth.signOut();
    const signIn = first.auth.signInWithPassword(credentials);
    await first.server.answer(200, bob);
    await signIn;
    await HeldChannel.deliver(HeldChannel.posted.splice(0).reverse());

    expect(second.events).toEqual([['SIGNED_IN', 'bob-id']]);
    expect((await second.auth.getSession()).data?.user.id).toBe('bob-id');
  });

  it.each([
    ['with a channel', true],
    ['without BroadcastChannel', false],
  ])('does not bring back an account signed out elsewhere, %s', async (_case, channel) => {
    if (!channel) {
      vi.stubGlobal('BroadcastChannel', undefined);
    }
    const { storage, token } = sharedStorage(alice);
    const [first, second] = [openTab(storage), openTab(storage)];
    const renewal = second.auth.refreshSession();
    await settled();

    await first.auth.signOut();
    await HeldChannel.deliver();
    await second.server.answer(200, renewed);

    expect((await renewal).error?.code).toBe('not_signed_in');
    expect(token()).toBeUndefined();
    expect(second.events).toEqual([['SIGNED_OUT', undefined]]);
  });

  it.each([
    ['accepted', 200, renewed],
    ['refused', 400, { error: 'invalid_grant', message: 'revoked' }],
  ])(
    'keeps the account signed in elsewhere when a renewal is %s late',
    async (_c, status, body) => {
      // No channel: the tab that signed in may be closed before its message leaves.
      vi.stubGlobal('BroadcastChannel', undefined);
      const { storage, token } = sharedStorage(alice);
      const [first, second] = [openTab(storage), openTab(storage)];
      const renewal = second.auth.refreshSession();
      await settled();

      const signIn = first.auth.signInWithPassword(credentials);
      await first.server.answer(200, bob);
      await signIn;
      await second.server.answer(status, body);

      expect((await renewal).data?.user.id).toBe('bob-id');
      expect(token()).toBe('bob-token');
      expect(second.events).toEqual([['SIGNED_IN', 'bob-id']]);
    },
  );

  it('does not store the former account again after a change of user', async () => {
    const { storage, token } = sharedStorage(alice);
    const [first, second] = [openTab(storage), openTab(storage)];
    const update = second.auth.updateUser({ data: { theme: 'dark' } });
    await settled();

    await first.auth.signOut();
    await second.server.answer(200, userBody({ user_metadata: { theme: 'dark' } }));
    await update;

    expect(token()).toBeUndefined();
    expect(second.events).toEqual([['SIGNED_OUT', undefined]]);
  });

  it('keeps a sign-in made here while a message is read', async () => {
    const { storage, token } = sharedStorage(alice);
    const [first, second] = [openTab(storage), openTab(storage)];
    await second.auth.getSession();
    const signIn = second.auth.signInWithPassword(credentials);
    await first.auth.signOut();

    await Promise.all([second.server.answer(200, bob), HeldChannel.deliver()]);
    await signIn;

    expect(token()).toBe('bob-token');
    expect((await second.auth.getSession()).data?.user.id).toBe('bob-id');
  });

  it('opens no channel outside a browser, nor without a storage', () => {
    createClient({ url: 'https://demo.example.test', apiKey: 'public-key' });
    vi.unstubAllGlobals();
    vi.stubGlobal('BroadcastChannel', HeldChannel);
    openTab(sharedStorage().storage);

    expect(HeldChannel.open).toEqual([]);
  });
});
