import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('offline Owner provisioning utility', () => {
  it('has valid Node.js syntax without requiring a setup run', () => {
    const script = resolve(process.cwd(), 'scripts/projectflow-owner.mjs')
    const result = spawnSync(process.execPath, ['--check', script], { encoding: 'utf8' })
    expect(result.status, result.stderr || result.stdout).toBe(0)
  })
})
