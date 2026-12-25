import { pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const pbkdf2Async = promisify(pbkdf2)
export const LOCAL_PASSWORD_ITERATIONS = 600_000
const SALT_BYTES = 16
const KEY_BYTES = 32

export interface PasswordDigest {
  saltHex: string
  passwordHashHex: string
  iterations: number
}

export async function hashLocalPassword(password: string): Promise<PasswordDigest> {
  validateLocalPassword(password)
  const salt = randomBytes(SALT_BYTES)
  const key = await pbkdf2Async(password, salt, LOCAL_PASSWORD_ITERATIONS, KEY_BYTES, 'sha256')
  return {
    saltHex: salt.toString('hex'),
    passwordHashHex: key.toString('hex'),
    iterations: LOCAL_PASSWORD_ITERATIONS,
  }
}

export async function verifyLocalPassword(password: string, digest: PasswordDigest): Promise<boolean> {
  if (typeof password !== 'string' || password.length > 256) return false
  if (!/^[a-f0-9]{32}$/i.test(digest.saltHex)
    || !/^[a-f0-9]{64}$/i.test(digest.passwordHashHex)
    || !Number.isInteger(digest.iterations)
    || digest.iterations < 100_000
    || digest.iterations > 2_000_000) return false

  const salt = Buffer.from(digest.saltHex, 'hex')
  const expected = Buffer.from(digest.passwordHashHex, 'hex')
  const actual = await pbkdf2Async(password, salt, digest.iterations, KEY_BYTES, 'sha256')
  return timingSafeEqual(actual, expected)
}

export function validateLocalPassword(password: string): void {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) {
    throw new Error('Password must contain between 12 and 256 characters.')
  }
}

export function normalizeUsername(username: string): string {
  return username.trim().toLocaleLowerCase('en-US')
}
