import {
  listMicrophones, microphoneSupported, microphoneUnsupportedMessage, recordMicrophone,
  recordingLimit, requiresMicrophoneSelection, transcribeJapanese
} from './microphone.mjs'

const secretKey = 'openai-transcription'

export function registerPushToTalk(orca, {
  getRun, describe, verify, send, record = recordMicrophone, transcribe = transcribeJapanese,
  available = microphoneSupported, microphoneRequired = requiresMicrophoneSelection,
  microphones = listMicrophones
}) {
  let take = null
  let devices = []
  let sessionKey = null

  async function keyringReady() {
    const { status } = await orca.host.call('secrets.protection', {})
    return status === 'os-keyring'
  }

  async function getKey(keyringAvailable) {
    if (sessionKey) return sessionKey
    if (!(keyringAvailable ?? await keyringReady())) return null
    const { value } = await orca.host.call('secrets.get', { key: secretKey })
    return typeof value === 'string' && value.trim() ? value.trim() : null
  }

  function finishTake(capture) {
    clearTimeout(capture.timer)
    if (take === capture) take = null
  }

  function cancel(capture) {
    capture.cancel.abort()
    finishTake(capture)
  }

  function isCurrent(capture) {
    return take === capture && !capture.signal.aborted && getRun() === capture.run
  }

  orca.panels?.handle('ptt.microphones', async (_, { signal }) => {
    if (!microphoneRequired) return { required: false, devices: [] }
    try {
      devices = await microphones(signal)
      return { required: true, devices }
    } catch (error) {
      devices = []
      return { required: true, devices, message: error.message }
    }
  })

  orca.panels?.handle('ptt.info', async (_, { signal }) => {
    if (!available) return { message: microphoneUnsupportedMessage }
    const keyringAvailable = await keyringReady()
    const run = getRun()
    const keyStatus = {
      keyringAvailable, configured: Boolean(await getKey(keyringAvailable)), sessionOnly: Boolean(sessionKey)
    }
    if (!run) return { ...keyStatus, message: 'Choose a chat to send to.' }
    const destination = await describe(run.target, signal)
    if (!destination || getRun() !== run) return { ...keyStatus, message: 'Choose an available chat.' }
    return {
      ...keyStatus, destination,
      target: { id: run.target.id, environment: run.target.environment }
    }
  })

  orca.panels?.handle('ptt.useSessionKey', async ({ value }, { signal }) => {
    signal.throwIfAborted()
    const key = typeof value === 'string' ? value.trim() : ''
    if (!available || !key) return { message: 'Enter an OpenAI API key.' }
    sessionKey = key
    return { configured: true }
  })

  orca.panels?.handle('ptt.clearSessionKey', async () => {
    if (take && sessionKey) cancel(take)
    sessionKey = null
    return {}
  })

  orca.panels?.handle('ptt.press', async ({ token, target, device }, { signal }) => {
    if (!available) return { message: microphoneUnsupportedMessage }
    if (take) return { message: 'A recording or send is already in progress.' }
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return { message: 'Invalid recording.' }
    const run = getRun()
    if (!run || run.target.id !== target?.id || run.target.environment !== target?.environment) {
      return { message: 'The selected chat changed. Refresh before recording.' }
    }
    if (microphoneRequired && !devices.some(item => item.id === device)) {
      return { message: 'Choose an available Windows microphone.' }
    }
    const cancelController = new AbortController()
    const capture = {
      token, run, cancel: cancelController,
      signal: AbortSignal.any([cancelController.signal, run.stop.signal]),
      recording: null, finishing: false, timer: null, key: null
    }
    take = capture
    capture.timer = setTimeout(() => cancel(capture), recordingLimit)
    try {
      capture.key = await getKey()
      if (!capture.key) throw Error('Enter an OpenAI API key first.')
      if (signal.aborted || !isCurrent(capture)) {
        cancel(capture)
        return { message: 'Recording canceled.' }
      }
      capture.recording = record(capture.signal, { device: microphoneRequired ? device : undefined })
      return { recording: true }
    } catch (error) {
      cancel(capture)
      return { message: error.message }
    }
  })

  orca.panels?.handle('ptt.release', async ({ token }, { signal }) => {
    const capture = take
    if (capture?.token !== token || !capture || capture.finishing) return {}
    if (!capture.recording) {
      cancel(capture)
      return { message: 'Released before recording started. Nothing sent.' }
    }
    capture.finishing = true
    clearTimeout(capture.timer)
    const operation = AbortSignal.any([signal, capture.signal])
    try {
      const audio = await capture.recording.finish()
      if (!audio) return { message: 'No usable audio was captured. Nothing sent.' }
      operation.throwIfAborted()
      if (!isCurrent(capture) || !await verify(capture.run.target, operation)) {
        return { message: 'The selected chat is unavailable. Nothing sent.' }
      }
      const text = await transcribe(audio, capture.key, operation)
      operation.throwIfAborted()
      if (!isCurrent(capture)) return { message: 'The selected chat changed. Nothing sent.' }
      if (!text) return { message: 'No speech was transcribed. Nothing sent.' }
      try {
        await send(capture.run.target, text, operation)
      } catch {
        return { message: 'Could not confirm the send. Check the chat before trying again.' }
      }
      return { sent: true }
    } catch (error) {
      return { message: operation.aborted ? 'Recording canceled.' : error.message }
    } finally {
      cancel(capture)
    }
  })

  orca.panels?.handle('ptt.cancel', async ({ token }) => {
    if (take?.token === token && take) cancel(take)
    return {}
  })

  return () => {
    if (take) cancel(take)
    sessionKey = null
  }
}
