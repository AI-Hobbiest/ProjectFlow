import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

interface LockRecord {
  pid: number
  startedAt: string
  nonce: string
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'EEXIST'
}

/**
 * Prevents two local ProjectFlow processes from opening the same SQLite files.
 * Stale locks are never removed automatically: the operator must first verify
 * that the recorded process is no longer running.
 */
export async function acquireLocalRuntimeLock(lockPathInput: string): Promise<{
  lockPath: string
  release(): Promise<void>
}> {
  if (!lockPathInput.trim()) throw new Error('A local runtime lock path is required.')
  const lockPath = resolve(lockPathInput)
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 })

  const record: LockRecord = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    nonce: randomBytes(24).toString('base64url'),
  }

  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(lockPath, 'wx', 0o600)
  } catch (error) {
    if (isAlreadyExists(error)) {
      let existing = 'The lock file exists.'
      try { existing = (await readFile(lockPath, 'utf8')).trim() } catch { /* Keep generic detail. */ }
      throw new Error(
        'ProjectFlow is already running or a previous runtime lock remains. '
        + 'Do not delete the lock until you verify its recorded process is no longer running. '
        + existing,
      )
    }
    throw error
  }

  try {
    await handle.writeFile(JSON.stringify(record) + '\n', 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close()
    try { await unlink(lockPath) } catch { /* Best-effort cleanup. */ }
    throw error
  }

  let released = false
  return {
    lockPath,
    async release() {
      if (released) return
      released = true
      try {
        const current = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<LockRecord>
        if (current.nonce === record.nonce && current.pid === record.pid) {
          await unlink(lockPath)
        }
      } catch {
        // Do not remove a missing, unreadable or replaced lock.
      } finally {
        await handle.close()
      }
    },
  }
}
