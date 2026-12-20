import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'

test('refreshing microphones leaves the selected chat and its connection alone', async () => {
  const controls = new Map()
  const calls = []
  const target = { id: 'chat-one', environment: 'local' }
  let devices = [{ id: 'cable', name: 'Virtual Cable' }]
  let info = { configured: true, keyringAvailable: true, target, destination: { title: 'Test chat' } }
  class Option {
    constructor(text, value) {
      this.text = text
      this.value = value
    }
  }
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (!controls.has(id)) {
        controls.set(id, {
          value: '', options: [], disabled: false,
          replaceChildren(...options) {
            this.options = options
            this.value = options[0]?.value ?? ''
          },
          addEventListener(name, handle) { this[name] = handle }
        })
      }
      return controls.get(id)
    }
  }
  const window = {
    addEventListener() {},
    orca: { host: { async call(_, { name }) {
      calls.push(name)
      const responses = {
        'ptt.connections': { connections: [{ id: 'local', name: 'This computer' }], target },
        'ptt.sessions': { sessions: [{ id: 'chat-one', title: 'Test chat' }] },
        'ptt.info': info,
        'ptt.microphones': { required: true, devices }
      }
      return { output: responses[name] }
    } } }
  }
  const script = await readFile(new URL('./push-to-talk-panel.js', import.meta.url), 'utf8')
  runInNewContext(script, { document, window, Option })
  await setImmediate()
  assert.equal(controls.get('microphone').value, 'cable')
  assert.equal(controls.get('chat').value, 'chat-one')
  assert.equal(controls.get('hold').disabled, false)

  devices = [{ id: 'usb', name: 'USB Microphone' }]
  calls.length = 0
  controls.get('refresh-microphones').click()
  await setImmediate()
  assert.deepEqual(calls, ['ptt.microphones'])
  assert.equal(controls.get('connection').value, 'local')
  assert.equal(controls.get('chat').value, 'chat-one')
  assert.deepEqual(controls.get('microphone').options.map(option => option.value), ['', 'usb'])
  assert.equal(controls.get('hold').disabled, true)
  controls.get('microphone').value = 'usb'
  controls.get('microphone').change()
  assert.equal(controls.get('hold').disabled, false)

  info = { configured: false, keyringAvailable: false, target, destination: { title: 'Test chat' } }
  controls.get('refresh').click()
  await setImmediate()
  assert.equal(controls.get('setup').hidden, false)
  assert.equal(controls.get('setup').open, true)
  assert.equal(controls.get('api-key').disabled, false)
  assert.equal(controls.get('save-key').disabled, false)
  assert.equal(controls.get('save-key').textContent, 'Use for this session')
  assert.match(controls.get('keyring-notice').textContent, /without saving/)

  info = { configured: false, keyringAvailable: true, target, destination: { title: 'Test chat' } }
  controls.get('refresh').click()
  await setImmediate()
  assert.equal(controls.get('api-key').disabled, false)
  assert.equal(controls.get('save-key').disabled, false)
  assert.equal(controls.get('save-key').textContent, 'Save key')
  assert.equal(controls.get('keyring-notice').hidden, true)
})
