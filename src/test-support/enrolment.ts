/** Enrolls a second factor on a real stack, whichever its version. */
import type { Enrolment, FreshProof } from '../auth-mfa.js';
import type { Result } from '../http.js';

interface Enroller {
  enroll(options: { friendlyName?: string } & FreshProof): Promise<Result<Enrolment>>;
}

/** Sends the password only when asked: v0.19.0 and older need no proof, and refuse the field. */
export async function enrollWithPassword(
  mfa: Enroller,
  currentPassword: string,
  options: { friendlyName?: string } = {},
): Promise<Result<Enrolment>> {
  const withoutProof = await mfa.enroll(options);
  return withoutProof.error?.code === 'reauthentication_needed'
    ? mfa.enroll({ ...options, currentPassword })
    : withoutProof;
}
