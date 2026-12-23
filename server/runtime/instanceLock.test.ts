import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acquireLocalRuntimeLock } from './instanceLock'

describe('local runtime instance lock', () => {
  let directory: string
  let path: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'projectflow-lock-'))
    path = join(directory, 'runtime.lock')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('permits one owner and blocks a second runtime', async () => {
    const first = await acquireLocalRuntimeLock(path)
    await expect(acquireLocalRuntimeLock(path)).rejects.toThrow(/already running/)
    const record = JSON.parse(await readFile(path, 'utf8')) as { pid: number; nonce: string }
    expect(record.pid).toBe(process.pid)
    expect(record.nonce).toBeTruthy()
    await first.release()
    const second = await acquireLocalRuntimeLock(path)
    await second.release()
  })

  it('does not silently remove a stale or unreadable lock', async () => {
    await import('node:fs/promises').then(({ writeFile }) => writeFile(path, '{"pid":999999,"nonce":"unknown"}'))
    await expect(acquireLocalRuntimeLock(path)).rejects.toThrow(/Do not delete the lock/)
  })

  it('releases only the lock file that it originally acquired', async () => {
    const first = await acquireLocalRuntimeLock(path)
    await rm(path)
    const replacement = await acquireLocalRuntimeLock(path)
    await first.release()
    expect(JSON.parse(await readFile(path, 'utf8')).nonce).not.toBe('')
    await replacement.release()
  })
})
