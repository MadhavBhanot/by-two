import type { Ack, Actor, ApiError, Command, CommandOf, Report } from '../../shared/api.ts'

/** Each tab acts for one colleague. "/?desk=D2" opens the desk as D2. */
export const ACTOR: Actor = new URLSearchParams(location.search).get('desk') === 'D2' ? 'D2' : 'D1'

let token: Promise<string> | null = null

function signIn() {
  token = request<{ token: string }>('/api/session', { actor: ACTOR }).then((s) => s.token)
  token.catch(() => (token = null))
  return token
}

/** Calls the desk API. Throws an Error whose message can be shown as it is. */
export async function api<T>(path: string, body?: object): Promise<T> {
  try {
    return await request<T>(path, body, await (token ?? signIn()))
  } catch (error) {
    if (!(error instanceof Failure && error.status === 401)) throw error
    // Demo sessions end when the server restarts. Trying again is safe, since nothing was saved.
    return request<T>(path, body, await signIn())
  }
}

let attempt = { content: '', requestId: '' }
export const lastRequestId = () => attempt.requestId

export type CommandArgs = { [T in Command['type']]: [type: T, occurredAt: number, data: CommandOf<T>['data']] }[Command['type']]

/** A retry of the same words keeps its request ID, so a save whose answer was lost cannot count twice. */
export function sendCommand({ runId, report }: { runId: string; report: Report }, ...[type, occurredAt, data]: CommandArgs): Promise<Ack> {
  const command = { type, runId, expectedVersion: report.editVersion, occurredAt, data }
  const content = JSON.stringify([report.reportId, command])
  if (attempt.content !== content) attempt = { content, requestId: crypto.randomUUID() }
  return api(`/api/cases/${report.reportId}/commands`, { ...command, requestId: attempt.requestId })
}

export class Failure extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, body?: object, bearer?: string): Promise<T> {
  let res: Response
  let reply: unknown
  try {
    res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(bearer && { authorization: `Bearer ${bearer}` }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    reply = await res.json()
  } catch {
    throw new Error('The server did not answer, so nothing is confirmed. Try again.')
  }
  if (!res.ok) throw new Failure(res.status, (reply as ApiError).message)
  return reply as T
}
