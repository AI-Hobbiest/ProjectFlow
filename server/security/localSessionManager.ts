import { randomBytes } from 'node:crypto'

export const LOCAL_SESSION_COOKIE = 'projectflow_session'
const SESSION_TTL_MS = 8 * 60 * 60 * 1000

export interface LocalSession {
  userId: string
  csrfToken: string
  expiresAt: number
}

export class LocalSessionManager {
  private readonly sessions = new Map<string, LocalSession>()

  create(userId: string): { sessionId: string; csrfToken: string; setCookie: string } {
    const sessionId = randomBytes(32).toString('base64url')
    const csrfToken = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + SESSION_TTL_MS
    this.sessions.set(sessionId, { userId, csrfToken, expiresAt })
    return {
      sessionId,
      csrfToken,
      setCookie: LOCAL_SESSION_COOKIE + '=' + sessionId
        + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000),
    }
  }

  get(sessionId: string | undefined): LocalSession | undefined {
    if (!sessionId) return undefined
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(sessionId)
      return undefined
    }
    return session
  }

  destroy(sessionId: string | undefined): void {
    if (sessionId) this.sessions.delete(sessionId)
  }

  clearCookie(): string {
    return LOCAL_SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'
  }

  size(): number {
    return this.sessions.size
  }
}

export function readSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined
  for (const part of cookieHeader.split(';')) {
    const [name, ...valueParts] = part.trim().split('=')
    if (name === LOCAL_SESSION_COOKIE) return valueParts.join('=') || undefined
  }
  return undefined
}

export function hasValidCsrfToken(session: LocalSession, supplied: string | undefined): boolean {
  if (!supplied || supplied.length !== session.csrfToken.length) return false
  let mismatch = 0
  for (let index = 0; index < supplied.length; index += 1) {
    mismatch |= supplied.charCodeAt(index) ^ session.csrfToken.charCodeAt(index)
  }
  return mismatch === 0
}
