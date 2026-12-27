/**
 * Two real tabs of Chrome that share `localStorage`: a sign-out and a sign-in in one reach the
 * other. Run with `pnpm test:browser`.
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { sessionBody } from './test-support/fake-fetch.js';

const page = `<!doctype html>
<script type="importmap">{"imports":{"zod":"/node_modules/zod/index.js"}}</script>
<script type="module">
  import { createClient } from '/dist/index.js';
  const client = createClient({ url: location.origin, apiKey: 'public-key', storage: localStorage });
  window.events = [];
  client.auth.onAuthStateChange((event, session) => events.push([event, session?.user.email]));
  window.auth = client.auth;
</script>`;

let server: Server;
let browser: Browser;
let tabs: Page[];

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url?.split('?')[0] ?? '';
    if (path === '/') {
      response.setHeader('Content-Type', 'text/html').end(page);
    } else if (path === '/auth/v1/token') {
      const session = sessionBody('token', 'refresh', Math.floor(Date.now() / 1000) + 900);
      response.setHeader('Content-Type', 'application/json').end(JSON.stringify(session));
    } else if (path === '/auth/v1/logout') {
      response.writeHead(204).end();
    } else if (/^\/(dist|node_modules\/zod)\/[\w./-]+\.js$/.test(path) && !path.includes('..')) {
      readFile(join(import.meta.dirname, '..', path)).then(
        (script) => response.setHeader('Content-Type', 'text/javascript').end(script),
        () => response.writeHead(404).end(),
      );
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const executablePath = process.env.CHROME_PATH;
  browser = await chromium.launch(
    executablePath === undefined ? { channel: 'chrome' } : { executablePath },
  );
  const context = await browser.newContext();
  tabs = await Promise.all([context.newPage(), context.newPage()]);
  for (const tab of tabs) {
    await tab.goto(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`);
    await tab.waitForFunction('window.auth !== undefined');
  }
}, 30_000);

afterAll(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

it('signs the other tab in, then out, within a second', async () => {
  const [first, second] = tabs;
  const events = () => second?.evaluate('window.events');

  await first?.evaluate(`auth.signInWithPassword({ email: 'a@example.com', password: 'x' })`);
  await expect.poll(events, { timeout: 1000 }).toEqual([['SIGNED_IN', 'alice@example.com']]);
  // A tab that closes right after a sign-out has told the others.
  await first?.evaluate('auth.signOut()');
  await first?.close();

  await expect.poll(events, { timeout: 1000 }).toEqual([
    ['SIGNED_IN', 'alice@example.com'],
    ['SIGNED_OUT', undefined],
  ]);
  expect(await second?.evaluate('auth.getSession()')).toEqual({ data: null, error: null });
});
