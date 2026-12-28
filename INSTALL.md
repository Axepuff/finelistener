# Install the FineListener release candidate

Download builds only from [FineListener Releases](https://github.com/Axepuff/finelistener/releases). This guide covers **1.6.0-rc.1**.

## Choose a download

| Computer | Recommended download |
| --- | --- |
| Windows x64 | `FineListener-1.6.0-rc.1-win-x64-setup.exe` |
| Mac with Apple Silicon (M1 or later) | `FineListener-1.6.0-rc.1-mac-arm64.dmg` |

Windows requires Windows 10 version 1903 or later. The Mac build targets macOS 15 or later on Apple Silicon; no Intel Mac, Windows ARM or Linux build is provided. A Mac ZIP archive is also available for manual extraction.

The Windows installer includes CPU, CUDA and Vulkan support. Installation, transcription with the included model and speaker analysis work offline. The Mac build supports Metal and CPU. You do not need Node.js, Python, a CUDA Toolkit or a Hugging Face account to use the app.

## Windows

1. Run the downloaded `-setup.exe` and start FineListener.
2. This release candidate is not signed with a trusted publisher certificate. If SmartScreen shows **Windows protected your PC**, verify that the file came from the official release, then choose **More info → Run anyway** if available. Organization policies or Smart App Control may prevent an override; do not disable system-wide protection to install the beta.
3. Allow microphone access when prompted if you want to record a microphone.

On first use, FineListener checks acceleration locally with synthetic data. Transcription tries CUDA on discrete NVIDIA cards, then Vulkan on compatible discrete cards, then CPU. Speaker analysis in Auto and optional summaries try Vulkan before CPU. Computers with only integrated graphics use CPU. After a hardware or driver change, use the same installation.

Before upgrading, quit the previous version and back up your sessions and recordings. Use the same Windows account. Setup reuses the previous Inno GPU installation directory. Older Squirrel installations remain separate. Launch the new **FineListener** shortcut and check your sessions and settings before removing an older installation.

## macOS

1. Open the `.dmg` and drag **Finelistener.app** into **Applications**. Eject the disk image, then launch the app from Applications.
2. This release candidate uses an ad-hoc signature and is not notarized by Apple. If macOS blocks it because the developer cannot be verified, open **System Settings → Privacy & Security → Open Anyway** after attempting to launch it, then confirm **Open**. See [Apple's instructions](https://support.apple.com/en-sg/guide/mac-help/mchleab3a043/mac).
3. Allow microphone and system-audio recording permissions when requested for the sources you want to record. Restart the app if macOS requests it.

If the verified official build remains blocked by download quarantine, you can remove that attribute from this app in Terminal:

```bash
xattr -dr com.apple.quarantine "/Applications/Finelistener.app"
```

This changes the quarantine attribute only for that app and its contents. It does not repair a corrupted download or an invalid signature. If macOS reports malware, do not bypass that warning. See the [Apple `xattr` manual](https://github.com/apple-oss-distributions/file_cmds/blob/main/xattr/xattr.1).

## First transcription

Import an audio file or make a recording, then select **Transcribe** at the top of the right panel. A basic Whisper transcription model is bundled. Audio and transcripts are processed and stored locally.

The app includes the Nemotron model and runtime. It verifies and extracts the bundled component into its local cache when needed, then reuses it offline. Microphone-only recordings use a single speaker label without running the model. The app manages the separate `finelistener-nemotron-*.zip` release assets automatically.

On Apple Silicon, the first GPU capability check can take about a minute while Metal shaders are compiled. If GPU analysis fails, select **CPU** in **Speaker analysis device** and retry; saved transcription remains available.

## First summary

After completing a transcription, open **Summary**. Choose **Download model** to install Qwen3-4B-Instruct-2507 Q4_K_M separately (about 2.50 GB of download and storage). This model is not bundled with the installer; once downloaded, it can be reused offline.

Edit **Prompt** to describe what to include, choose a preset if you like, then select **Generate summary**. You can also opt in to automatic generation while the model downloads. The **Brief overview** and **Detailed notes** are generated on your computer and saved with the session. If you stop generation, keep the same prompt and choose **Continue** when available. If brief generation fails after detailed notes are complete, choose **Generate brief summary** to retry with the same prompt.

Summaries can omit details or contain incorrect claims. Review important results against the saved transcript and recording.

## Verify a download

Compare the result with the matching filename in `SHA256SUMS.txt` from the release.

Windows PowerShell:

```powershell
Get-FileHash .\FineListener-1.6.0-rc.1-win-x64-setup.exe -Algorithm SHA256
```

macOS Terminal:

```bash
shasum -a 256 ~/Downloads/FineListener-1.6.0-rc.1-mac-arm64.dmg
```

## Updates and feedback

This release candidate does not install updates automatically. Download and install a newer release when available. Keep a backup of important recordings before testing prereleases.

Report problems in [GitHub Issues](https://github.com/Axepuff/finelistener/issues), including the app version, operating system, graphics hardware and steps to reproduce. Do not attach private recordings or transcripts unless you intend to share them publicly.
