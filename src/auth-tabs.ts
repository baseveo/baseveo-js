/**
 * What the tabs of an application tell each other about the session they share in storage.
 * @module
 */
import { runsInBrowser } from './runtime.js';

/** The changes that a tab tells the others. */
const announcedEvents = ['SIGNED_IN', 'TOKEN_REFRESHED', 'SIGNED_OUT'] as const;

/** A change that a tab tells the others. */
export type AnnouncedEvent = (typeof announcedEvents)[number];

/**
 * Tells the other tabs that the stored session changed, never the session itself: they read it
 * from the storage. Only browsers have tabs. Elsewhere, on a server above all, clients that have
 * the same storage key may hold the sessions of different users, and an open channel would keep
 * the process alive.
 */
export class TabChannel {
  readonly #channel: BroadcastChannel | undefined;

  /** @param onChange Receives what another tab, or another client of this page, announces. */
  constructor(storageKey: string, onChange: (event: AnnouncedEvent) => void) {
    if (!runsInBrowser() || !('BroadcastChannel' in globalThis)) {
      return;
    }
    try {
      this.#channel = new BroadcastChannel(storageKey);
    } catch {
      // Refused to a page without an origin of its own, such as a sandboxed frame.
      return;
    }
    this.#channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      const event = announcedEvents.find((known) => known === data);
      if (event !== undefined) {
        onChange(event);
      }
    });
  }

  /** Tells the other tabs of `event`, if it replaced or ended the stored tokens. */
  announce(event: string): void {
    // A verified second factor renews the tokens: for the other tabs, it is a renewal.
    const told = event === 'MFA_CHALLENGE_VERIFIED' ? 'TOKEN_REFRESHED' : event;
    if (announcedEvents.some((known) => known === told)) {
      this.#channel?.postMessage(told);
    }
  }
}
