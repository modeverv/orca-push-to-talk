# Push to Talk

Hold Space to record, then release to transcribe and send to a selected local or paired Orca chat. Use Orca 1.4.314 or later.

## Install and use

Install Push to Talk from the [Orca community catalog](https://orca.dev/plugins/modeverv/orca-push-to-talk) or from the release tag:

```sh
orca plugin install modeverv/orca-push-to-talk --ref v0.1.1
```

Use `orca-ide` on Linux. Open **Push to Talk**, choose **Send to** and **Chat**, then enter an OpenAI API key. Focus **Hold Space to record** and hold Space while you speak. Release Space to send. Escape or leaving the recording button cancels the take.

Push to Talk keeps its chat selection in its own Orca storage. **Save key** uses Orca’s system keyring protection.

If your system keychain is unavailable, choose **Use for this session**. The key stays in memory and must be entered again when Orca or the plugin restarts. To save the key between sessions, enable or unlock the desktop keychain and press **Refresh chats**. On KDE the keychain is KDE Wallet.

- **macOS:** Install FFmpeg and allow microphone access when macOS asks.
- **Linux:** Install FFmpeg with PulseAudio input support and select the default microphone in your desktop sound settings. PipeWire can provide the PulseAudio interface through `pipewire-pulse`.
- **Windows:** Install a native FFmpeg build with DirectShow input support. Choose the microphone by name in the Push to Talk panel, and allow microphone access for desktop apps in Windows settings. Use **Refresh microphones** after connecting or enabling a microphone.

The worker sends the recording to the OpenAI Transcriptions API. [Voice Exchange](https://github.com/modeverv/orca-voice-exchange) can play replies independently if you want both features.

## Verified on real devices

- **macOS:** A MacBook Pro recorded and transcribed a Japanese message and sent it to a paired MacBook Pro chat.
- **Windows:** The user tested voice input on a Lenovo ThinkBook. The resulting Japanese message arrived in the paired MacBook Pro chat. A separate test on the ThinkBook captured a Japanese audio signal through a virtual cable and checked that a release dispatched once. The input device used for the live message was not recorded.
- **Linux:** A Lenovo ThinkBook running Ubuntu 26.04 LTS captured a signal from its built-in microphone. In a live trial on the same machine, a Japanese voice message reached the selected Orca chat on a paired MacBook Pro using a session-only API key. A separate Docker test exercised capture and dispatch through a virtual microphone with a test destination.

## Verification

Run `orca plugin validate .` and `orca plugin test .` from this folder. Use `orca-ide` on Linux.

For the Linux recording integration test, use an isolated PulseAudio session. Create a null sink, set its monitor as the default source, and set `VOICE_EXCHANGE_TEST_SINK` to the sink name and `VOICE_EXCHANGE_TEST_SPEECH` to a speech WAV. The test plays the WAV into the virtual microphone and checks recording and dispatch using transcription and chat fixtures.

[MIT](LICENSE)
