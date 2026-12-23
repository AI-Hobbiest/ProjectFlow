import type { IncomingMessage } from 'node:http'

export const LOCAL_API_HOST = '127.0.0.1'

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::ffff:127.0.0.1'
}

/** Reject DNS aliases, non-loopback peers, foreign origins and cross-site fetches. */
export function validateLocalRequest(
  request: IncomingMessage,
  port: number,
  requireOrigin: boolean,
): { ok: true } | { ok: false; status: number; message: string } {
  if (!isLoopbackAddress(request.socket.remoteAddress)) {
    return { ok: false, status: 403, message: 'ProjectFlow accepts connections from this device only.' }
  }

  const expectedHost = LOCAL_API_HOST + ':' + port
  if (request.headers.host !== expectedHost) {
    return { ok: false, status: 403, message: 'The request host is not the ProjectFlow loopback address.' }
  }

  const expectedOrigin = 'http://' + expectedHost
  const origin = request.headers.origin
  if (requireOrigin && !origin) {
    return { ok: false, status: 403, message: 'A same-origin request is required.' }
  }
  if (origin && origin !== expectedOrigin) {
    return { ok: false, status: 403, message: 'Cross-origin requests are not allowed.' }
  }

  const fetchSite = request.headers['sec-fetch-site']
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { ok: false, status: 403, message: 'Cross-site requests are not allowed.' }
  }

  return { ok: true }
}
