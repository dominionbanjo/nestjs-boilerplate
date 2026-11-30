import { hashPassword, verifyPassword } from './password.util';

describe('password hashing (scrypt)', () => {
  it('produces a self-describing digest and verifies the password', async () => {
    const digest = await hashPassword('Correct horse battery staple');
    expect(digest.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(await verifyPassword('Correct horse battery staple', digest)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const digest = await hashPassword('s3cret-password');
    expect(await verifyPassword('s3cret-password!', digest)).toBe(false);
  });

  it('salts each hash independently', async () => {
    const a = await hashPassword('same-password');
    const b = await hashPassword('same-password');
    expect(a).not.toEqual(b);
    expect(await verifyPassword('same-password', a)).toBe(true);
    expect(await verifyPassword('same-password', b)).toBe(true);
  });

  it('returns false for malformed or missing digests', async () => {
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await verifyPassword('x', 'not-a-digest')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$1$2$3$bad')).toBe(false);
  });
});
