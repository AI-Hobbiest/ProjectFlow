import type { ProjectFlowSyncHub, SyncHubAcknowledgementRef, SyncHubPackageRef } from './syncHub'

type GitHubEntry = { name: string; path: string; type: 'file' | 'dir'; sha?: string; content?: string; encoding?: string }
type GitHubFile = { content?: string; encoding?: string; type?: string }
const API = 'https://api.github.com'
const ROOT = 'projectflow-demo-sync'

function segment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new Error(label + ' contains unsupported characters.')
  return value
}
function encodeBase64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
function decodeBase64(value: string): string {
  const binary = atob(value.replace(/\s/g, ''))
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/**
 * GitHub repository transport for the ProjectFlow demo environment.
 * Only encrypted, signed sync packages and acknowledgements are written.
 * The dedicated data branch is deliberately separate from main so sync writes
 * cannot trigger GitHub Pages deployments.
 */
export class GitHubDemoProjectFlowSyncHub implements ProjectFlowSyncHub {
  private constructor(
    private readonly owner: string,
    private readonly repository: string,
    private readonly branch: string,
    private readonly hubId: string,
    private readonly token: string,
  ) {}

  static async connect(options: {
    owner: string; repository: string; branch: string; hubId: string; token: string
  }): Promise<GitHubDemoProjectFlowSyncHub> {
    const owner = segment(options.owner, 'GitHub owner')
    const repository = segment(options.repository, 'GitHub repository')
    const branch = segment(options.branch, 'GitHub data branch')
    const hubId = segment(options.hubId, 'Hub ID')
    const token = options.token.trim()
    if (!token) throw new Error('Enter a fine-grained GitHub token with Contents read/write access to the ProjectFlow demo repository.')
    const hub = new GitHubDemoProjectFlowSyncHub(owner, repository, branch, hubId, token)
    const repositoryResponse = await hub.request('GET', '')
    if (!repositoryResponse.ok) throw new Error('The GitHub repository could not be accessed (' + repositoryResponse.status + ').')
    const branchResponse = await fetch(API + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repository) + '/branches/' + encodeURIComponent(branch), {
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28' },
      cache: 'no-store',
    })
    if (!branchResponse.ok) {
      const raw = await branchResponse.clone().text().catch(() => '')
      let detail = ''
      try {
        const payload = JSON.parse(raw) as { message?: unknown }
        if (typeof payload.message === 'string') detail = payload.message
      } catch { /* Ignore non-JSON response bodies. */ }
      throw new Error('GitHub branch check failed (' + branchResponse.status + '). ' + (detail || 'The dedicated data branch is unavailable.') + ' Contact the ProjectFlow Owner; do not use main for demo sync.')
    }
    return hub
  }

  async getHubId(): Promise<string> { return this.hubId }

  private path(relative: string): string {
    return [ROOT, this.hubId, relative].filter(Boolean).join('/')
  }

  private async request(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<Response> {
    const url = path
      ? API + '/repos/' + encodeURIComponent(this.owner) + '/' + encodeURIComponent(this.repository)
        + '/contents/' + path.split('/').map(encodeURIComponent).join('/')
        + (method === 'GET' ? '?ref=' + encodeURIComponent(this.branch) : '')
      : API + '/repos/' + encodeURIComponent(this.owner) + '/' + encodeURIComponent(this.repository)
    const response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + this.token,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
    })
    if (response.status === 401 || response.status === 403) {
      const raw = await response.clone().text().catch(() => '')
      let githubMessage = ''
      try {
        const payload = JSON.parse(raw) as { message?: unknown }
        if (typeof payload.message === 'string') githubMessage = payload.message
      } catch { /* GitHub may return a non-JSON error body. */ }
      const requestId = response.headers.get('x-github-request-id')
      const remaining = response.headers.get('x-ratelimit-remaining')
      const reset = response.headers.get('x-ratelimit-reset')
      const rateLimitHint = response.status === 403 && (remaining === '0' || /rate limit/i.test(githubMessage))
        ? ' GitHub rate limit is exhausted; wait for the reset time before retrying.'
        : ''
      throw new Error(
        'GitHub API ' + method + ' ' + (path || 'repository') + ' failed (' + response.status + '). '
        + (githubMessage || 'GitHub denied this request.') + rateLimitHint
        + (requestId ? ' Request ID: ' + requestId + '.' : '')
        + (remaining !== null ? ' Rate-limit remaining: ' + remaining + '.' : '')
        + (reset ? ' Rate-limit reset (Unix): ' + reset + '.' : '')
      )
    }
    return response
  }

  private async listDirectory(path: string): Promise<GitHubEntry[]> {
    const response = await this.request('GET', path)
    if (response.status === 404) return []
    if (!response.ok) throw new Error('GitHub directory read failed (' + response.status + '). Check the data branch and repository permissions.')
    const value = await response.json() as unknown
    if (!Array.isArray(value)) throw new Error('GitHub returned an unexpected directory response.')
    return value as GitHubEntry[]
  }

  private async readText(path: string): Promise<string> {
    const response = await this.request('GET', path)
    if (!response.ok) throw new Error('GitHub sync file read failed (' + response.status + ').')
    const file = await response.json() as GitHubFile
    if (file.encoding !== 'base64' || typeof file.content !== 'string') throw new Error('GitHub sync file is not a base64 text file.')
    return decodeBase64(file.content)
  }

  private async writeImmutable(path: string, content: string): Promise<void> {
    const existing = await this.request('GET', path)
    if (existing.ok) {
      const file = await existing.json() as GitHubFile
      if (file.encoding === 'base64' && typeof file.content === 'string' && decodeBase64(file.content) === content) return
      throw new Error('An immutable GitHub sync file already exists with different contents.')
    }
    if (existing.status !== 404) throw new Error('GitHub sync write pre-check failed (' + existing.status + ').')
    const response = await this.request('PUT', path, {
      message: 'ProjectFlow demo sync: publish encrypted package',
      content: encodeBase64(content),
      branch: this.branch,
    })
    if (response.ok) return
    // Another device may have published the same immutable filename concurrently.
    if (response.status === 409 || response.status === 422) {
      const retry = await this.request('GET', path)
      if (retry.ok) {
        const file = await retry.json() as GitHubFile
        if (file.encoding === 'base64' && typeof file.content === 'string' && decodeBase64(file.content) === content) return
      }
    }
    throw new Error('GitHub could not publish the sync package (' + response.status + '). The local outbox is retained for retry.')
  }

  async publishPackage(input: { sourceDeviceId: string; packageId: string; packageSequence: number; encryptedPackage: string }): Promise<SyncHubPackageRef> {
    const sourceDeviceId = segment(input.sourceDeviceId, 'Device ID')
    const packageId = segment(input.packageId, 'Package ID')
    if (!Number.isSafeInteger(input.packageSequence) || input.packageSequence < 1) throw new Error('Package sequence must be positive.')
    const fileName = String(input.packageSequence).padStart(12, '0') + '-' + packageId + '.pfpkg'
    await this.writeImmutable(this.path('packages/' + sourceDeviceId + '/' + fileName), input.encryptedPackage)
    return { packageId, sourceDeviceId, fileName, packageSequence: input.packageSequence }
  }

  async listPackages(excludeDeviceId?: string): Promise<SyncHubPackageRef[]> {
    const devices = await this.listDirectory(this.path('packages'))
    const result: SyncHubPackageRef[] = []
    for (const device of devices.filter(item => item.type === 'dir')) {
      if (excludeDeviceId && device.name === excludeDeviceId) continue
      const sourceDeviceId = segment(device.name, 'Device ID')
      const files = await this.listDirectory(this.path('packages/' + sourceDeviceId))
      for (const file of files.filter(item => item.type === 'file' && item.name.endsWith('.pfpkg'))) {
        const match = file.name.match(/^(\d+)-([A-Za-z0-9_-]{1,100})\.pfpkg$/)
        if (match) result.push({ sourceDeviceId, fileName: file.name, packageSequence: Number(match[1]), packageId: match[2] })
      }
    }
    return result.sort((a, b) => a.sourceDeviceId.localeCompare(b.sourceDeviceId) || a.packageSequence - b.packageSequence)
  }

  async readPackage(ref: SyncHubPackageRef): Promise<string> {
    const deviceId = segment(ref.sourceDeviceId, 'Device ID')
    segment(ref.packageId, 'Package ID')
    if (!/^\d{12}-[A-Za-z0-9_-]{1,100}\.pfpkg$/.test(ref.fileName)) throw new Error('Invalid GitHub package filename.')
    return this.readText(this.path('packages/' + deviceId + '/' + ref.fileName))
  }

  async publishAcknowledgement(input: { acknowledgingDeviceId: string; packageId: string; signedAcknowledgement: string }): Promise<SyncHubAcknowledgementRef> {
    const acknowledgingDeviceId = segment(input.acknowledgingDeviceId, 'Acknowledging device ID')
    const packageId = segment(input.packageId, 'Package ID')
    const fileName = packageId + '.ack'
    await this.writeImmutable(this.path('acknowledgements/' + acknowledgingDeviceId + '/' + fileName), input.signedAcknowledgement)
    return { packageId, acknowledgingDeviceId, fileName }
  }

  async listAcknowledgements(): Promise<SyncHubAcknowledgementRef[]> {
    const devices = await this.listDirectory(this.path('acknowledgements'))
    const result: SyncHubAcknowledgementRef[] = []
    for (const device of devices.filter(item => item.type === 'dir')) {
      const acknowledgingDeviceId = segment(device.name, 'Acknowledging device ID')
      const files = await this.listDirectory(this.path('acknowledgements/' + acknowledgingDeviceId))
      for (const file of files.filter(item => item.type === 'file' && item.name.endsWith('.ack'))) {
        const packageId = file.name.slice(0, -4)
        if (/^[A-Za-z0-9_-]{1,100}$/.test(packageId)) result.push({ packageId, acknowledgingDeviceId, fileName: file.name })
      }
    }
    return result
  }

  async readAcknowledgement(ref: SyncHubAcknowledgementRef): Promise<string> {
    const deviceId = segment(ref.acknowledgingDeviceId, 'Acknowledging device ID')
    const packageId = segment(ref.packageId, 'Package ID')
    if (ref.fileName !== packageId + '.ack') throw new Error('Invalid GitHub acknowledgement filename.')
    return this.readText(this.path('acknowledgements/' + deviceId + '/' + ref.fileName))
  }
}
