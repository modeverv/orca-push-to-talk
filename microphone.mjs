import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const sampleRate = 16000
export const recordingLimit = 60000
const microphoneInputs = new Map([
  ['darwin', ['-f', 'avfoundation', '-i', ':default']],
  ['linux', ['-f', 'pulse', '-i', 'default']]
])
export const requiresMicrophoneSelection = process.platform === 'win32'
export const microphoneSupported = requiresMicrophoneSelection || microphoneInputs.has(process.platform)
export const microphoneUnsupportedMessage = 'Push to Talk requires macOS, Linux, or Windows.'
const exec = promisify(execFile)

function wave(pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(pcm.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function hasUsableAudio(pcm) {
  if (pcm.length < sampleRate / 2) return false
  for (let offset = 0; offset < pcm.length - 1; offset += 2) {
    if (Math.abs(pcm.readInt16LE(offset)) > 160) return true
  }
  return false
}

function ffmpegPath() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const winGet = join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe')
    if (existsSync(winGet)) return winGet
  }
  return process.platform === 'darwin'
    ? ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(existsSync) ?? 'ffmpeg'
    : 'ffmpeg'
}

export function directShowMicrophones(output) {
  const devices = []
  let current
  for (const line of output.split(/\r?\n/)) {
    const name = line.match(/^\[(?:dshow|in#\d+) @ [^\]]+\]\s+"(.+)" \((audio|video|none)\)\s*$/)
    if (name) {
      current = name[2] === 'audio' ? { id: name[1], name: name[1] } : undefined
      if (current) devices.push(current)
      continue
    }
    const alternative = line.match(/^\[(?:dshow|in#\d+) @ [^\]]+\]\s+Alternative name "(.+)"\s*$/)
    if (current && alternative) current.id = alternative[1]
  }
  return [...new Map(devices.map(device => [device.id, device])).values()]
}

export async function listMicrophones(signal) {
  try {
    const { stderr } = await exec(ffmpegPath(), ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
      signal, windowsHide: true, timeout: 10000
    })
    return directShowMicrophones(stderr)
  } catch (error) {
    signal.throwIfAborted()
    if (error.code === 'ENOENT') throw Error('Install FFmpeg to list Windows microphones.')
    // FFmpeg normally exits with an error after listing devices for the dummy input.
    const devices = directShowMicrophones(error.stderr ?? '')
    if (devices.length) return devices
    throw Error('Could not list microphones. Check FFmpeg DirectShow support and Windows microphone access.')
  }
}

export function recordMicrophone(signal, {
  command = ffmpegPath(), device, input = device && process.platform === 'win32'
    ? ['-f', 'dshow', '-i', 'audio=' + device] : microphoneInputs.get(process.platform)
} = {}) {
  if (!input && requiresMicrophoneSelection) throw Error('Choose a Windows microphone first.')
  if (!input) throw Error(microphoneUnsupportedMessage)
  signal.throwIfAborted()
  const child = spawn(command, [
    '-hide_banner', '-loglevel', 'error', ...input,
    '-t', String(recordingLimit / 1000), '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'
  ], { signal, timeout: recordingLimit + 5000, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  let failure = null
  const chunks = []
  child.stdout.on('data', chunk => chunks.push(chunk))
  child.stdin.on('error', () => {})
  child.once('error', error => { failure = error })
  const done = new Promise(resolve => {
    child.once('close', code => resolve({ code, failure }))
  })
  return {
    async finish() {
      child.stdin.end('q\n')
      const { code, failure } = await done
      signal.throwIfAborted()
      if (failure?.code === 'ENOENT') throw Error('Install FFmpeg to record from this panel.')
      if (code !== 0 || failure) {
        const requirement = process.platform === 'linux'
          ? 'FFmpeg PulseAudio support and the default microphone'
          : 'FFmpeg and microphone access'
        throw Error(`Could not record. Check ${requirement}.`)
      }
      const pcm = Buffer.concat(chunks)
      return hasUsableAudio(pcm) ? wave(pcm) : null
    }
  }
}

export async function transcribeJapanese(audio, key, signal, request = fetch) {
  const body = new FormData()
  body.set('model', 'gpt-transcribe')
  body.set('languages[]', 'ja')
  body.set('file', new Blob([audio], { type: 'audio/wav' }), 'speech.wav')
  const response = await request('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key },
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    redirect: 'error'
  })
  if (!response.ok) throw Error('OpenAI could not transcribe this recording (HTTP ' + response.status + ').')
  const { text } = await response.json()
  return typeof text === 'string' ? text.trim() : ''
}
