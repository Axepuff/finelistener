# FineListener 1.6.0-rc.1

This release candidate is for manual testing. Back up your sessions and any recordings awaiting recovery before testing an upgrade.

## What's new since 1.6.0-beta.1

- **Playback.** Start listening while the waveform is being prepared. FineListener releases open audio streams before deleting a session.
- **Recording.** Closing the workspace or quitting the app waits for active recording to finish saving.
- **Desktop runtime.** Electron 45.8.2 applies navigation and permission restrictions from the first window. Playback is limited to audio from opened sessions.
- **Installation.** The Windows GPU build uses a self-contained Inno Setup installer. The app and Windows installers use the new FineListener icon.

## Downloads

| Platform | Installer | ZIP archive |
| --- | --- | --- |
| Windows x64 CPU | [Download installer](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/FineListener-1.6.0-rc.1-win-x64-cpu-setup.exe) | [Download ZIP](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/FineListener-1.6.0-rc.1-win-x64-cpu.zip) |
| Windows x64 GPU | [Download installer](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/FineListener-1.6.0-rc.1-win-x64-gpu-setup.exe) | [Download ZIP](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/FineListener-1.6.0-rc.1-win-x64-gpu.zip) |
| macOS Apple Silicon | [Download DMG](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/FineListener-1.6.0-rc.1-mac-arm64.dmg) | [Download ZIP](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/FineListener-1.6.0-rc.1-mac-arm64.zip) |

Choose Windows CPU if you are unsure which Windows build to use. The Mac build targets macOS 15 or later on M1 or newer; Intel Macs are not supported by this release. Windows requires Windows 10 version 1903 or later.

[Installation and first-launch instructions](https://github.com/Axepuff/finelistener/blob/v1.6.0-rc.1/INSTALL.md) · [SHA-256 checksums](https://github.com/Axepuff/finelistener/releases/download/v1.6.0-rc.1/SHA256SUMS.txt)

The installer includes the basic Whisper transcription model and Nemotron 3 for speaker analysis. Audio processing stays on your computer. No Python installation, CUDA Toolkit or account login is required. Choose the installer or ZIP for your platform from the table above. FineListener manages the separate Nemotron component files automatically.

## First launch

**Windows:** the Windows build is unsigned and may show SmartScreen's **Windows protected your PC** prompt. For a verified official download, use **More info → Run anyway** if your computer permits it.

**macOS:** drag the app to Applications. The Mac build has an ad-hoc signature and is not notarized. After a blocked launch, use **System Settings → Privacy & Security → Open Anyway**. The installation guide includes a targeted Terminal fallback for download quarantine.

## Release candidate limitations

- This is a prerelease. Clean-machine installation, the full packaged macOS UI and broader GPU/driver combinations still need user testing. Build and native-component smoke checks do not replace those checks.
- The first Metal capability check may take about a minute. If GPU speaker analysis fails, choose CPU and retry; the saved transcript remains available.
- Automatic updates are not included. Install newer releases manually.
- Recognition and speaker labels can be inaccurate, especially during overlapping speech. Review important transcripts.
- Summaries can omit details or contain incorrect claims. Check important results against the transcript and recording. Generation can fail; completed detailed notes are saved so the brief can be retried with the same prompt.

[Report a problem](https://github.com/Axepuff/finelistener/issues) with the version, OS, selected build and reproduction steps. Avoid attaching private recordings or transcripts.
