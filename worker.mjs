import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { registerPushToTalk } from './push-to-talk.mjs'

const exec = promisify(execFile)
const orcaCli = {
  darwin: '/Applications/Orca.app/Contents/Resources/bin/orca',
  linux: 'orca-ide',
  win32: 'orca.exe'
}[process.platform]
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9._][a-zA-Z0-9._-]{0,159}$/.test(value)
const bareId = value => typeof value === 'string' ? value.replace(/^orca_session_id:/, '') : ''
const label = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 160) : ''

async function callCli(args, signal) {
  const env = { ...process.env }
  delete env.ORCA_PAIRING_CODE
  delete env.ORCA_ENVIRONMENT
  if (process.platform === 'linux') {
    env.PATH = [env.PATH ?? '/usr/bin:/bin', join(homedir(), '.local', 'bin')].join(delimiter)
  }
  // The native binary works from a desktop worker even when its launcher does not.
  const bundled = process.platform === 'win32' && env.LOCALAPPDATA &&
    join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
  const linuxShim = process.platform === 'linux' &&
    join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca', 'linux-orca-cli-shim', 'orca-ide')
  const native = [linuxShim, bundled].find(path => path && existsSync(path))
  const command = env.ORCA_CLI_COMMAND || native || orcaCli
  const { stdout } = await exec(command, [...args, '--json'], {
    env, signal, timeout: 6500, maxBuffer: 16 * 1024 * 1024, windowsHide: true
  })
  const { ok, result } = JSON.parse(stdout)
  if (!ok || !result) throw Error('Could not reach Orca.')
  return result
}

export function registerWorker(orca, { cli = callCli, ...captureOptions } = {}) {
  let current = null
  let restored
  let selecting = false
  let disposed = false

  function restore() {
    restored ??= orca.host.call('storage.get', { key: 'target' }).then(({ value }) => {
      if (!disposed && validId(value?.id) && validId(value?.environment)) {
        current = { target: value, stop: new AbortController() }
      }
    }).catch(() => { restored = undefined })
    return restored
  }

  async function connections(signal) {
    const { environments } = await cli(['environment', 'list'], signal)
    return [{ id: 'local', name: 'This computer' }, ...environments
      .filter(env => validId(env.id) && env.id !== 'local')
      .map(env => ({ id: env.id, name: label(env.name) || 'Paired Orca server' }))]
  }

  async function sessions(environment, signal) {
    const { agents, truncated } = await cli(['agent', 'list', '--environment', environment], signal)
    const items = new Map()
    for (const agent of agents) {
      const id = bareId(agent.orcaSessionId)
      if (!validId(id)) continue
      items.set(id, !items.has(id) && agent.kind === 'chat' ? {
        id, title: label(agent.title) || label(agent.agent) || 'Chat',
        detail: [label(agent.repo), label(agent.workspace)].filter(Boolean).join(' · '),
        updatedAt: Number.isFinite(agent.updatedAt) ? agent.updatedAt : 0
      } : null)
    }
    return {
      sessions: [...items.values()].filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt),
      truncated: truncated === true
    }
  }

  function agentArgs(verb, target) {
    return ['agent', verb, 'orca_session_id:' + target.id, '--environment', target.environment]
  }

  const stopCapture = registerPushToTalk(orca, {
    getRun: () => selecting ? null : current,
    describe: async (target, signal) => {
      const connection = (await connections(signal)).find(item => item.id === target.environment)
      if (!connection) return null
      const { sessions: chats } = await sessions(target.environment, signal)
      const chat = chats.find(item => item.id === target.id)
      return chat && { title: chat.title, detail: [connection.name, chat.detail].filter(Boolean).join(' · ') }
    },
    verify: async (target, signal) => {
      const summary = await cli(agentArgs('show', target), signal)
      return summary.kind === 'chat' && bareId(summary.orcaSessionId) === target.id &&
        summary.places?.length === 1 && summary.places[0].kind === 'chat' &&
        bareId(summary.places[0].orcaSessionId) === target.id
    },
    send: (target, text, signal) => cli([...agentArgs('send', target), '--text', text], signal),
    ...captureOptions
  })

  orca.panels.handle('ptt.connections', async (_, { signal }) => {
    await restore()
    return { connections: await connections(signal), target: current?.target ?? null }
  })
  orca.panels.handle('ptt.sessions', async ({ environment }, { signal }) => {
    if (!(await connections(signal)).some(item => item.id === environment)) return { sessions: [] }
    return sessions(environment, signal)
  })
  orca.panels.handle('ptt.select', async ({ id, environment }, { signal }) => {
    if (selecting || disposed) return { message: 'Please wait before selecting a chat.' }
    selecting = true
    try {
      await restore()
      if (!(await connections(signal)).some(item => item.id === environment) ||
          !(await sessions(environment, signal)).sessions.some(chat => chat.id === id)) {
        return { message: 'The selected chat is unavailable.' }
      }
      signal.throwIfAborted()
      if (disposed) return {}
      stopCapture()
      current?.stop.abort()
      current = null
      const target = { id, environment }
      await orca.host.call('storage.set', { key: 'target', value: target })
      if (disposed) return {}
      current = { target, stop: new AbortController() }
      return { target }
    } catch {
      return { message: 'Could not select the chat.' }
    } finally {
      selecting = false
    }
  })
  return () => {
    disposed = true
    stopCapture()
    current?.stop.abort()
    current = null
  }
}

let dispose
export default function activate(orca) {
  dispose = registerWorker(orca)
}

export function deactivate() {
  dispose?.()
  dispose = undefined
}
