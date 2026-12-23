import { describe, expect, it } from 'vitest'
import { hashLocalPassword, verifyLocalPassword, validateLocalPassword } from './localPassword'

describe('local password handling', () => {
  it('rejects short passwords', () => {
    expect(() => validateLocalPassword('short')).toThrow(/12 and 256/)
  })

  it('hashes with a unique salt and verifies in constant-time comparison path', async () => {
    const first = await hashLocalPassword('correct horse battery staple')
    const second = await hashLocalPassword('correct horse battery staple')
    expect(first.saltHex).not.toBe(second.saltHex)
    expect(await verifyLocalPassword('correct horse battery staple', first)).toBe(true)
    expect(await verifyLocalPassword('incorrect password', first)).toBe(false)
  })
})
