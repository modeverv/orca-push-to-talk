import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { directShowMicrophones, recordMicrophone, transcribeJapanese } from './microphone.mjs'
import { registerPushToTalk } from './push-to-talk.mjs'
import { registerWorker } from './worker.mjs'

const exec = promisify(execFile)

const token = 'ab'.repeat(16)
const target = { id: 'fixture', environment: 'paired' }
const phrase = '試験用の発話です。'

function fixture(t, overrides = {}) {
  const handlers = new Map()
  const calls = []
  let run = { target, stop: new AbortController() }
  const close = registerPushToTalk({
    host: { call: async name => name === 'secrets.get'
      ? { value: 'test-key' } : { status: 'os-keyring' } },
    panels: { handle: (name, handler) => handlers.set(name, handler) }
  }, {
    available: true,
    microphoneRequired: false,
    getRun: () => run,
    describe: async () => ({ title: 'Fixture chat', detail: 'Paired' }),
    verify: async () => true,
    record: () => {
      calls.push('start')
      return { finish: async () => { calls.push('finish'); return Buffer.from('audio') } }
    },
    transcribe: async () => { calls.push('transcribe'); return phrase },
    send: async (destination, text) => { calls.push({ destination, text }) },
    ...overrides
  })
  t.after(close)
  const { signal } = new AbortController()
  return {
    calls,
    info: () => handlers.get('ptt.info')({}, { signal }),
    microphones: () => handlers.get('ptt.microphones')({}, { signal }),
    press: (destination = target, device) =>
      handlers.get('ptt.press')({ token, target: destination, device }, { signal }),
    release: () => handlers.get('ptt.release')({ token }, { signal }),
    cancel: () => handlers.get('ptt.cancel')({ token }, { signal }),
    switchChat: () => {
      run.stop.abort()
      run = { target: { ...target, environment: 'local' }, stop: new AbortController() }
    }
  }
}

test('Windows uses only an audio device from the DirectShow device list', async t => {
  const microphones = directShowMicrophones([
    '[dshow @ 1234] "Camera" (video)',
    '[dshow @ 1234]   Alternative name "camera-id"',
    '[in#0 @ 1234] "マイク" (audio)',
    '[in#0 @ 1234]   Alternative name "microphone-id"'
  ].join('\r\n'))
  assert.deepEqual(microphones, [{ id: 'microphone-id', name: 'マイク' }])
  const qa = fixture(t, {
    microphoneRequired: true,
    microphones: async () => microphones,
    record: (_, { device }) => {
      assert.equal(device, 'microphone-id')
      return { finish: async () => Buffer.from('audio') }
    }
  })
  assert.deepEqual(await qa.microphones(), { required: true, devices: microphones })
  assert.match((await qa.press(target, 'camera-id')).message, /Choose/)
  assert.deepEqual(await qa.press(target, 'microphone-id'), { recording: true })
  assert.deepEqual(await qa.release(), { sent: true })
})

test('holding starts recording, and only one release sends the final transcript to the chosen chat', async t => {
  const qa = fixture(t)
  assert.deepEqual(await qa.info(), {
    configured: true, keyringAvailable: true, sessionOnly: false, target,
    destination: { title: 'Fixture chat', detail: 'Paired' }
  })
  assert.deepEqual(await qa.press(), { recording: true })
  assert.deepEqual(qa.calls, ['start'])
  assert.match((await qa.press()).message, /in progress/)
  const [result, repeat] = await Promise.all([qa.release(), qa.release()])
  assert.deepEqual(result, { sent: true })
  assert.deepEqual(repeat, {})
  assert.deepEqual(qa.calls, ['start', 'finish', 'transcribe', { destination: target, text: phrase }])
})

test('a session key supports sending without reading or writing the keyring', async t => {
  const handlers = new Map()
  const calls = []
  const run = { target, stop: new AbortController() }
  const stop = registerPushToTalk({
    host: { call: async name => {
      calls.push(name)
      assert.equal(name, 'secrets.protection')
      return { status: 'unavailable' }
    } },
    panels: { handle: (name, handler) => handlers.set(name, handler) }
  }, {
    available: true, microphoneRequired: false,
    getRun: () => run, describe: async () => ({ title: 'Fixture chat' }), verify: async () => true,
    record: () => ({ finish: async () => Buffer.from('audio') }),
    transcribe: async (_, key) => { assert.equal(key, 'session-test-key'); return phrase },
    send: async () => {}
  })
  t.after(stop)
  const { signal } = new AbortController()
  const call = (name, data = {}) => handlers.get(name)(data, { signal })
  assert.equal((await call('ptt.info')).configured, false)
  assert.deepEqual(await call('ptt.useSessionKey', { value: ' session-test-key ' }), { configured: true })
  assert.equal((await call('ptt.info')).sessionOnly, true)
  assert.deepEqual(await call('ptt.press', { token, target }), { recording: true })
  assert.deepEqual(await call('ptt.release', { token }), { sent: true })
  await call('ptt.clearSessionKey')
  assert.equal((await call('ptt.info')).configured, false)
  assert.match((await call('ptt.press', { token, target })).message, /Enter an OpenAI API key/)
  assert.ok(calls.length > 0)
})

test('a stale selection, an early release and a canceled hold never send', async t => {
  const qa = fixture(t)
  assert.match((await qa.press({ ...target, environment: 'local' })).message, /changed/)
  const press = qa.press()
  assert.match((await qa.release()).message, /before recording started/)
  assert.match((await press).message, /canceled/)
  assert.deepEqual(qa.calls, [])
  await qa.press()
  await qa.cancel()
  assert.deepEqual(await qa.release(), {})
  assert.deepEqual(qa.calls, ['start'])
})

test('switching chats while transcription is in progress prevents dispatch', async t => {
  let unblock
  let started
  const transcribing = new Promise(resolve => { started = resolve })
  const qa = fixture(t, { transcribe: () => new Promise(resolve => {
    unblock = resolve
    started()
  }) })
  await qa.press()
  const release = qa.release()
  await transcribing
  qa.switchChat()
  unblock(phrase)
  assert.match((await release).message, /canceled/)
  assert.deepEqual(qa.calls, ['start', 'finish'])
})

test('an empty transcript is never sent', async t => {
  const qa = fixture(t, { transcribe: async () => '' })
  await qa.press()
  assert.match((await qa.release()).message, /No speech/)
  assert.deepEqual(qa.calls, ['start', 'finish'])
})

test('FFmpeg capture feeds a WAV to the transcription request and filters silence', {
  skip: spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status !== 0
}, async () => {
  const { signal } = new AbortController()
  const sample = recordMicrophone(signal, { input: ['-re', '-f', 'lavfi', '-i', 'sine=frequency=750'] })
  await setTimeout(900)
  const wav = await sample.finish()
  assert.ok(wav)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.ok(wav.length > 8044)
  const text = await transcribeJapanese(wav, 'test-key', signal, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions')
    assert.equal(options.headers.Authorization, 'Bearer test-key')
    assert.equal(options.body.get('model'), 'gpt-transcribe')
    assert.equal(options.body.get('languages[]'), 'ja')
    assert.deepEqual(Buffer.from(await options.body.get('file').arrayBuffer()), wav)
    return { ok: true, json: async () => ({ text: ' ' + phrase + ' ' }) }
  })
  assert.equal(text, phrase)
  const silent = recordMicrophone(signal, { input: ['-re', '-f', 'lavfi', '-i', 'anullsrc'] })
  await setTimeout(900)
  assert.equal(await silent.finish(), null)
})

const localChat = { id: 'shared', environment: 'local' }
const pairedChat = { id: 'shared', environment: 'paired' }

function standalone(t, options = {}, storage = new Map()) {
  const handlers = new Map()
  const calls = []
  const agent = { kind: 'chat', orcaSessionId: 'orca_session_id:shared', title: 'Fixture chat' }
  const close = registerWorker({
    host: { call: async (method, { key, value } = {}) => {
      if (method === 'storage.get') return { value: storage.get(key) }
      if (method === 'storage.set') storage.set(key, value)
      if (method === 'secrets.protection') return { status: 'os-keyring' }
      if (method === 'secrets.get') return { value: 'test-key' }
      return {}
    } },
    panels: { handle: (name, handler) => handlers.set(name, handler) }
  }, {
    cli: async args => {
      calls.push(args)
      if (args[0] === 'environment') return { environments: [{ id: 'paired', name: 'Work Mac' }] }
      if (args[1] === 'list') return {
        agents: [agent, { ...agent, kind: 'terminal', orcaSessionId: 'orca_session_id:terminal' }]
      }
      if (args[1] === 'show') return { ...agent, places: [agent] }
      return { accepted: true }
    },
    ...options
  })
  t.after(close)
  const { signal } = new AbortController()
  return { call: (name, body = {}) => handlers.get(name)(body, { signal }), calls, close, storage }
}

test('the standalone plugin saves a named chat and restores it without a playback plugin', async t => {
  const first = standalone(t, { available: true })
  assert.equal((await first.call('ptt.connections')).target, null)
  assert.deepEqual((await first.call('ptt.sessions', { environment: 'paired' })).sessions.map(s => s.id), ['shared'])
  assert.match((await first.call('ptt.select', { ...pairedChat, id: 'terminal' })).message, /unavailable/)
  assert.deepEqual(await first.call('ptt.select', pairedChat), { target: pairedChat })
  first.close()
  const reopened = standalone(t, { available: true }, first.storage)
  assert.deepEqual((await reopened.call('ptt.connections')).target, pairedChat)
  assert.deepEqual((await reopened.call('ptt.info')).target, pairedChat)
  assert.match((await reopened.call('ptt.press', { token, target: localChat })).message, /changed/)
  assert.ok(reopened.calls.every(([group]) => group === 'agent' || group === 'environment'))
})

const speechSample = process.env.VOICE_EXCHANGE_TEST_SPEECH
const testSink = process.env.VOICE_EXCHANGE_TEST_SINK

test('Linux records the default PulseAudio input and sends one message per hold', {
  skip: process.platform !== 'linux' || !speechSample || !testSink,
  timeout: 20000
}, async t => {
  let captures = 0
  const qa = standalone(t, {
    transcribe: (audio, key, operation) => transcribeJapanese(audio, key, operation, async (_, { body }) => {
      const wav = Buffer.from(await body.get('file').arrayBuffer())
      assert.deepEqual(wav, audio)
      assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
      assert.equal(wav.readUInt16LE(22), 1)
      assert.equal(wav.readUInt32LE(24), 16000)
      assert.ok(wav.length > 16044, 'captured at least half a second')
      assert.ok(wav.subarray(44).some(byte => byte !== 0), 'captured non-silent audio')
      captures += 1
      return { ok: true, json: async () => ({ text: phrase }) }
    })
  })
  const { call } = qa
  for (const [index, target] of [localChat, pairedChat].entries()) {
    const token = String(index + 1).repeat(32)
    assert.deepEqual(await call('ptt.select', target), { target })
    assert.equal((await call('ptt.info')).configured, true)
    assert.deepEqual(await call('ptt.press', { token, target }), { recording: true })
    // Wait for FFmpeg to attach its recording stream before playing the fixture.
    await exec('sh', ['-c', 'until pactl list short source-outputs | grep -q .; do sleep 0.05; done'],
      { timeout: 4000 })
    await exec('paplay', ['--device', testSink, speechSample], { timeout: 8000 })
    assert.deepEqual(await call('ptt.release', { token }), { sent: true })
    assert.deepEqual(await call('ptt.release', { token }), {})
  }
  assert.equal(captures, 2)
  assert.deepEqual(qa.calls.filter(([, verb]) => verb === 'send'),
    [localChat, pairedChat].map(({ environment, id }) => [
      'agent', 'send', 'orca_session_id:' + id, '--environment', environment, '--text', phrase
    ]))
})
