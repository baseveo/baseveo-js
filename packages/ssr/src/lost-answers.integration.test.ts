/**
 * Loses the answers of a real Baseveo stack after it did what it was asked, and has requests of one
 * session race each other. Same variables as `stack.integration.test.ts`, and second factors on
 * (`MFA_ENCRYPTION_KEY`).
 */
import { randomUUID } from 'node:crypto';

import type { Result } from '@baseveo/baseveo-js';
import { expect, it } from 'vitest';

import { enrollWithPassword } from '../../../src/test-support/enrolment.js';
import { currentTOTPCode } from '../../../src/test-support/totp.js';
import { browser } from './test-support/browser.js';

function requiredVariable(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} must be set to run the integration tests`);
  }
  return value;
}

const password = 'correct horse battery staple';
const cookie = '__Host-baseveo-session';

/** A browser whose application can lose the next answer: the gateway sent it, nobody got it. */
function visitor() {
  let losing = false;
  let requests = 0;
  const { visit, jar } = browser({
    url: requiredVariable('BASEVEO_URL'),
    apiKey: requiredVariable('BASEVEO_ANON_KEY'),
    applicationKey: requiredVariable('BASEVEO_APPLICATION_KEY'),
    fetch: async (input, init) => {
      requests += 1;
      const response = await fetch(input, init);
      if (losing) {
        await response.arrayBuffer();
        expect(response.status).toBeLessThan(300);
        throw new TypeError('the connection was cut');
      }
      return response;
    },
  });
  return {
    visit,
    jar,
    /** Does something whose answer is lost, and expects one request: nothing is sent again. */
    async lose(action: () => Promise<Result<unknown>>): Promise<void> {
      losing = true;
      requests = 0;
      const { error } = await action();
      losing = false;
      expect(error?.code).toBe('network_error');
      expect(requests).toBe(1);
    },
    level: async () => (await visit({ method: 'GET' }).auth.getSession()).data?.session.aal,
    refusal: async () =>
      (await visit({ method: 'GET' }).auth.getSession()).error?.details.reason ?? null,
  };
}

type Visitor = ReturnType<typeof visitor>;

/** Another browser with a copy of the cookie. */
function copyOf({ jar }: Visitor): Visitor {
  const copy = visitor();
  copy.jar.set(cookie, jar.get(cookie) ?? '');
  return copy;
}

async function signedUp() {
  const email = `${randomUUID()}@ssr.test`;
  const person = visitor();
  expect((await person.visit().auth.signUp({ email, password })).error).toBeNull();
  return { person, email };
}

/** A user with a second factor, signed in with their password only, and codes that work once. */
async function withSecondFactor() {
  const { person, email } = await signedUp();
  const enrolment = await enrollWithPassword(person.visit().auth.mfa, password);
  const raised = await person.visit().auth.mfa.challengeAndVerify({
    factorId: enrolment.data?.id ?? '',
    code: currentTOTPCode(enrolment.data?.totp.secret ?? ''),
  });
  expect(raised.error).toBeNull();
  const { data } = await person.visit().auth.mfa.generateRecoveryCodes();
  const again = visitor();
  expect((await again.visit().auth.signInWithPassword({ email, password })).error).toBeNull();
  expect(await again.level()).toBe('aal1');
  const codes = [...(data?.codes ?? [])];
  return { person: again, code: () => codes.pop() ?? '' };
}

it('signs in again after the answer to a sign-in was lost', async () => {
  const { email } = await signedUp();
  const person = visitor();

  await person.lose(() => person.visit().auth.signInWithPassword({ email, password }));

  expect(person.jar.size).toBe(0);
  expect((await person.visit({ method: 'GET' }).auth.getUser()).data).toBeNull();
  expect((await person.visit().auth.signInWithPassword({ email, password })).error).toBeNull();
  expect(await person.level()).toBe('aal1');
});

it('stays signed in at its level after the answer to a second factor was lost', async () => {
  const { person, code } = await withSecondFactor();
  const before = person.jar.get(cookie);

  await person.lose(() => person.visit().auth.mfa.verifyRecoveryCode({ code: code() }));

  expect(person.jar.get(cookie)).toBe(before);
  expect(await person.level()).toBe('aal1');

  const old = copyOf(person);
  expect((await person.visit().auth.mfa.verifyRecoveryCode({ code: code() })).error).toBeNull();
  // The old cookie works until the first use of the new one.
  expect(await old.level()).toBe('aal1');
  expect(await person.level()).toBe('aal2');
  expect(await old.refusal()).toBe('session_replaced');
});

it('needs the new password after the answer to its change was lost', async () => {
  const { person, email } = await signedUp();
  const elsewhere = visitor();
  await elsewhere.visit().auth.signInWithPassword({ email, password });
  const update = { password: `${password} 2`, currentPassword: password };

  await person.lose(() => person.visit().auth.updateUser(update));

  expect(await person.refusal()).toBe('session_replaced');
  expect(await elsewhere.refusal()).toBe('session_revoked');
  const signIn = (tried: string) =>
    person.visit().auth.signInWithPassword({ email, password: tried });
  expect((await signIn(password)).error?.code).toBe('invalid_grant');
  expect((await signIn(update.password)).error).toBeNull();
  expect(await person.level()).toBe('aal1');
});

it('is signed out after the answer to the sign-out was lost, and can sign out again', async () => {
  const { person } = await signedUp();

  await person.lose(() => person.visit().auth.signOut());

  // The application was not told, so the cookie stays: it opens nothing.
  expect(person.jar.has(cookie)).toBe(true);
  expect(await person.refusal()).toBe('session_revoked');
  expect((await person.visit().auth.signOut()).error).toBeNull();
  expect(person.jar.has(cookie)).toBe(false);
});

it('writes a row once when the answer is lost, and says that it does not know', async () => {
  const { person } = await signedUp();
  const title = randomUUID();

  await person.lose(async () => person.visit().from('todos').insert({ title }));

  const { data } = await person.visit({ method: 'GET' }).from('todos').select('title');
  expect(data).toEqual([{ title }]);
});

it('gives one session at aal2 to two second factors checked at once', async () => {
  const { person, code } = await withSecondFactor();
  const pair = [copyOf(person), copyOf(person)];

  const raised = await Promise.all(
    pair.map((one) => one.visit().auth.mfa.verifyRecoveryCode({ code: code() })),
  );
  expect(raised.map(({ error }) => error)).toEqual([null, null]);
  const levels = await Promise.all(pair.map((one) => one.level()));

  // The later one takes the place of the other, which nobody had used.
  expect(levels.filter((level) => level === 'aal2')).toHaveLength(1);
  expect(await person.refusal()).toBe('session_replaced');
});

it('never raises an old cookie that races the first use of the new one', async () => {
  const { person, code } = await withSecondFactor();
  const old = copyOf(person);
  expect((await person.visit().auth.mfa.verifyRecoveryCode({ code: code() })).error).toBeNull();

  const [levels, first] = await Promise.all([
    Promise.all(
      Array.from({ length: 100 }, async () => {
        const { data, error } = await old.visit({ method: 'GET' }).auth.getSession();
        return data?.session.aal ?? error?.details.reason;
      }),
    ),
    person.level(),
  ]);

  expect(first).toBe('aal2');
  expect(levels.filter((level) => level !== 'aal1' && level !== 'session_replaced')).toEqual([]);
  expect(await old.refusal()).toBe('session_replaced');
});
