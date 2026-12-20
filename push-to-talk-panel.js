'use strict'

const keyName = 'openai-transcription'
const hold = document.getElementById('hold')
const refresh = document.getElementById('refresh')
const connection = document.getElementById('connection')
const chat = document.getElementById('chat')
const microphoneControl = document.getElementById('microphone-control')
const microphone = document.getElementById('microphone')
const refreshMicrophonesButton = document.getElementById('refresh-microphones')
const status = document.getElementById('status')
const destination = document.getElementById('destination')
const setup = document.getElementById('setup')
const keyField = document.getElementById('api-key')
const saveKey = document.getElementById('save-key')
const keyringNotice = document.getElementById('keyring-notice')
const forget = document.getElementById('forget')
let target = null
let microphoneRequired = false
let refreshingMicrophones = false
let keyringAvailable = false
let sessionOnly = false
let active = null
let refreshGeneration = 0

async function request(name, input = {}, timeoutMs = 60000) {
  const { output } = await window.orca.host.call('plugin.request', { name, input, timeoutMs })
  return output
}

function updateHold() {
  hold.disabled = !target || refreshingMicrophones || (microphoneRequired && !microphone.value)
}

async function refreshMicrophones(announce = false) {
  if (active || refreshingMicrophones) return
  const selected = microphone.value
  refreshingMicrophones = true
  microphone.disabled = true
  refreshMicrophonesButton.disabled = true
  updateHold()
  if (announce) status.textContent = 'Refreshing microphones…'
  try {
    const audio = await request('ptt.microphones')
    microphoneRequired = audio.required
    microphoneControl.hidden = !microphoneRequired
    microphone.replaceChildren(new Option(audio.devices.length ? 'Choose a microphone' : 'No microphones available', ''),
      ...audio.devices.map(item => new Option(item.name, item.id)))
    if (audio.devices.some(item => item.id === selected)) microphone.value = selected
    else if (!announce && audio.devices.length === 1) microphone.value = audio.devices[0].id
    if (audio.message) status.textContent = audio.message
    else if (announce) {
      status.textContent = selected && microphone.value !== selected
        ? 'The selected microphone is unavailable. Choose an input device.'
        : audio.devices.length ? 'Microphone list refreshed.' : 'No microphones available.'
    }
  } catch {
    microphone.replaceChildren(new Option('Could not load microphones', ''))
    microphoneControl.hidden = false
    microphoneRequired = true
    status.textContent = 'Could not refresh microphones.'
  } finally {
    refreshingMicrophones = false
    microphone.disabled = microphone.options.length < 2
    refreshMicrophonesButton.disabled = false
    updateHold()
  }
}

async function load() {
  const generation = ++refreshGeneration
  target = null
  hold.disabled = true
  keyField.disabled = saveKey.disabled = true
  connection.disabled = true
  chat.disabled = true
  try {
    const result = await request('ptt.connections')
    if (generation !== refreshGeneration) return
    connection.replaceChildren(...result.connections.map(item => new Option(item.name, item.id)))
    if (result.connections.some(item => item.id === result.target?.environment)) {
      connection.value = result.target.environment
    }
    connection.disabled = false
    await browse(result.target, generation)
  } catch {
    if (generation === refreshGeneration) status.textContent = 'Could not load Push to Talk.'
  }
}

async function showTarget(generation) {
  const response = await request('ptt.info')
  if (generation !== refreshGeneration) return
  const selected = response.target?.environment === connection.value && response.target?.id === chat.value
  target = selected && response.configured ? response.target : null
  updateHold()
  const keyEntryAvailable = typeof response.configured === 'boolean'
  keyringAvailable = response.keyringAvailable === true
  sessionOnly = response.sessionOnly === true
  keyField.disabled = saveKey.disabled = !keyEntryAvailable
  saveKey.textContent = keyringAvailable ? 'Save key' : 'Use for this session'
  forget.disabled = !response.configured
  setup.hidden = !keyEntryAvailable
  keyringNotice.hidden = !keyEntryAvailable || (keyringAvailable && !sessionOnly)
  keyringNotice.textContent = sessionOnly ? 'The active key stays in memory until Orca or the plugin restarts.'
    : 'The system keychain is unavailable. Use the key for this session without saving it.'
  destination.textContent = selected && response.destination
    ? [response.destination.title, response.destination.detail].filter(Boolean).join(' · ')
    : response.message ?? 'Choose a chat to send to.'
  if (keyEntryAvailable && (!response.configured || !keyringAvailable)) setup.open = true
}

async function browse(saved, generation = ++refreshGeneration) {
  target = null
  hold.disabled = true
  chat.disabled = true
  chat.replaceChildren(new Option('Loading chats…', ''))
  try {
    const { sessions, truncated } = await request('ptt.sessions', { environment: connection.value })
    if (generation !== refreshGeneration) return
    chat.replaceChildren(new Option(sessions.length ? 'Choose a chat' : 'No chats available', ''),
      ...sessions.map(item => new Option([item.title, item.detail].filter(Boolean).join(' · '), item.id)))
    if (saved?.environment === connection.value && sessions.some(item => item.id === saved.id)) {
      chat.value = saved.id
    }
    chat.disabled = !sessions.length
    if (truncated) status.textContent = 'Some chats could not be listed.'
    await showTarget(generation)
  } catch {
    if (generation === refreshGeneration) status.textContent = 'Could not load chats.'
  }
}

async function selectChat() {
  const generation = ++refreshGeneration
  target = null
  hold.disabled = true
  if (!chat.value) {
    destination.textContent = 'Choose a chat to send to.'
    return
  }
  chat.disabled = true
  connection.disabled = true
  refresh.disabled = true
  try {
    const selection = await request('ptt.select', { environment: connection.value, id: chat.value })
    if (generation !== refreshGeneration) return
    if (!selection.target) {
      chat.value = ''
      status.textContent = selection.message ?? 'Could not select the chat.'
      return
    }
    status.textContent = ''
    await showTarget(generation)
  } catch {
    if (generation === refreshGeneration) status.textContent = 'Could not select the chat.'
  } finally {
    if (generation === refreshGeneration) {
      chat.disabled = false
      connection.disabled = false
      refresh.disabled = false
    }
  }
}

function idle(take) {
  if (active !== take) return
  clearTimeout(take.timer)
  active = null
  hold.dataset.recording = 'false'
  hold.removeAttribute('aria-disabled')
  refresh.disabled = false
  chat.disabled = false
  connection.disabled = false
  microphone.disabled = microphone.options.length < 2
  refreshMicrophonesButton.disabled = false
}

function cancel(message = 'Canceled.') {
  const take = active
  if (!take) return
  idle(take)
  status.textContent = typeof message === 'string' ? message : 'Canceled.'
  void request('ptt.cancel', { token: take.token }).catch(() => {})
}

function press(event) {
  if (event.code !== 'Space' || hold.disabled || !target || event.isComposing ||
      event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  if (event.repeat || active) return
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('')
  const take = {
    token, released: false,
    timer: setTimeout(() => cancel('Recording reached the time limit.'), 60000)
  }
  active = take
  refresh.disabled = true
  chat.disabled = true
  connection.disabled = true
  microphone.disabled = true
  refreshMicrophonesButton.disabled = true
  status.textContent = 'Starting microphone…'
  void request('ptt.press', { token, target, device: microphone.value }).then(result => {
    if (active === take && !take.released && result.recording) {
      hold.dataset.recording = 'true'
      status.textContent = 'Recording…'
    }
    if (active === take && !take.released && !result.recording) {
      status.textContent = result.message
      idle(take)
    }
  }, () => {
    if (active === take && !take.released) {
      status.textContent = 'Could not start recording.'
      idle(take)
    }
  })
}

async function release(event) {
  if (event.code !== 'Space') return
  event.preventDefault()
  const take = active
  if (!take || take.released) return
  take.released = true
  clearTimeout(take.timer)
  hold.dataset.recording = 'false'
  hold.setAttribute('aria-disabled', 'true')
  status.textContent = 'Transcribing and sending…'
  try {
    const result = await request('ptt.release', { token: take.token })
    if (active === take) {
      status.textContent = result.sent ? 'Sent.' : result.message ?? 'The recording expired.'
    }
  } catch {
    if (active === take) status.textContent = 'Could not confirm the send. Check the chat.'
  } finally {
    idle(take)
  }
}

hold.addEventListener('keydown', press)
hold.addEventListener('keyup', release)
hold.addEventListener('blur', cancel)
window.addEventListener('blur', cancel)
window.addEventListener('pagehide', cancel)
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && active) {
    event.preventDefault()
    cancel()
  }
})
refresh.addEventListener('click', () => void load())
refreshMicrophonesButton.addEventListener('click', () => void refreshMicrophones(true))
connection.addEventListener('change', () => void browse())
chat.addEventListener('change', () => void selectChat())
microphone.addEventListener('change', updateHold)
document.getElementById('key-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (keyField.disabled) return
  const value = keyField.value.trim()
  keyField.value = ''
  if (!value) return
  try {
    if (keyringAvailable) {
      await window.orca.host.call('secrets.set', { key: keyName, value })
      if (sessionOnly) await request('ptt.clearSessionKey')
      status.textContent = 'API key saved.'
    } else {
      const result = await request('ptt.useSessionKey', { value })
      if (!result.configured) throw Error()
      status.textContent = 'API key set for this session.'
    }
    await load()
  } catch {
    status.textContent = keyringAvailable
      ? 'Could not save the API key. Check your system keychain.'
      : 'Could not set the session API key.'
  }
})
forget.addEventListener('click', async () => {
  try {
    if (sessionOnly) await request('ptt.clearSessionKey')
    else await window.orca.host.call('secrets.delete', { key: keyName })
    status.textContent = 'API key removed.'
    await load()
  } catch {
    status.textContent = 'Could not remove the API key.'
  }
})
void refreshMicrophones()
void load()
