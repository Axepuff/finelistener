# FineListener

FineListener turns recordings and imported audio into searchable transcripts on your computer. Play back a passage, review speaker labels, generate a summary or export your notes as TXT or Markdown for Obsidian.

## Download

**1.6.0-rc.1 is a release candidate for manual testing.** [GitHub Releases](https://github.com/Axepuff/finelistener/releases) lists published builds for Windows x64 (one offline installer) and macOS 15+ on Apple Silicon. See the [installation guide](INSTALL.md) for checksums, signature warnings and permissions. Install updates manually.

## Your first transcript

1. Drop an audio file into the empty workspace or record a short sample. Allow access to the microphone or system audio for the sources you choose.
2. Select **Transcribe** in the right panel. The bundled Whisper model and speaker analysis work offline. For microphone-only recordings, FineListener uses a single speaker label.
3. Check names and important details against the audio. Save a TXT copy or export a Markdown note to your Obsidian vault.
4. For an optional summary, open **Summary**, select **Download model** (about 2.50 GB), then **Generate summary**. Check the result against the transcript before sharing it.

## Data, downloads and backups

FineListener processes speech and summaries locally. Extra Whisper models and the summary model download from Hugging Face. Builds missing the bundled speaker archive can fetch it from GitHub Releases. After installation, downloaded models can be reused offline.

To find your data, right-click a session and choose **Reveal session folder**. Each folder under `sessions` contains the session's own audio and saved results. Importing makes a copy of the source file. **Delete session** permanently removes the session copy and its results. The original import and notes exported outside the session folder remain separate.

Before upgrading, finish recording and quit FineListener. Copy the entire `sessions` folder and its sibling `recordings` folder, if present, to a private backup location. The latter can contain recordings awaiting recovery. Back up exported notes separately. Check the sync settings of your destination folder or vault before exporting sensitive material.

To [report a problem](https://github.com/Axepuff/finelistener/issues), include the version, OS, build, steps to reproduce and what you expected to happen. Issues are public. Remove personal details from logs and screenshots and keep private recordings and transcripts out of reports.

## Publishing a release

On Windows x64, run `npm ci` after switching to this release branch. The postinstall script uses Windows curl and tar to install [Gyan's FFmpeg 9.1 Essentials](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) in the existing `ffmpeg-static` package for development and packaging. It checks the archive SHA-256 before extraction. Other platforms use the binary supplied by `ffmpeg-static`.

Use the [release checklist](RELEASE_CHECKLIST.md) to record results for each build and obtain manual approval before publishing.

Update the version in `package.json` and `package-lock.json`, and prepare `RELEASE_NOTES.md` and `INSTALL.md` for that version. Push the matching `v<version>` tag from the checked release commit. The Release workflow checks the tag, runs typecheck, lint and tests, builds Windows x64 and macOS arm64, verifies speaker components and stages the Windows Setup, Mac DMG and Mac ZIP with `SHA256SUMS.txt`.

Tag runs upload the complete asset set to a **draft** GitHub Release. Versions containing a prerelease suffix are marked as prereleases. Inspect the draft and checks before publishing it, then verify anonymous installer and component downloads. A manual workflow run validates the same builds and staged assets without creating a release. The `release-assets` workflow artifact contains the exact files intended for publication.

Windows preparation bundles the Visual C++/OpenMP libraries beside native helpers and CUDA runtime libraries beside Whisper. Whisper loads GPU backends as optional modules so a missing graphics driver does not block CPU startup. Before packaging, `npm run make:win` runs two synthetic WAV requests on the same Whisper server using its native device selection. Run this on a physical GPU to exercise its kernels. Windows CI repeats inference on CPU with a system-only `PATH`. CI installs and compares the files on a runner without an NVIDIA driver.

Prepare the Windows assets with `npm run prebuild:assets:win-gpu`. The internal `win-x64-gpu` asset key identifies the runtime with optional acceleration and CPU support. The legacy CPU-only build remains available for development. `npm run make:win` uses Inno Setup to create `out/make/FineListener-Setup.exe` for the current user. GitHub's Windows Server 2022 runner includes the compiler. To build locally, install Inno Setup 6.3 or later. Add `ISCC.exe` to `PATH` if it is outside the default Inno Setup 6 location.

The minimal CUDA installation in CI omits `EULA.txt`, so the workflow downloads the matching official CUDA 12.4 license with a pinned SHA-256 before compiling and passes it to runtime preparation. Local full-toolkit builds use their installed `EULA.txt` by default.

The macOS release job uses an Apple Silicon macOS 26 runner with `MACOSX_DEPLOYMENT_TARGET=15.0`. Before upload, it verifies the packaged ad-hoc signature and the minimum OS recorded in every bundled Whisper executable/library. The supported minimum remains macOS 15.

## Audio and speaker labels

Sessions default to Optimized audio. Original/Optimized is remembered per session and applies to playback and subsequent recognition/analysis; original recordings and existing transcripts are preserved. Transcribe saves Whisper recognition before local speaker analysis. Speaker labels default on, with a remembered opt-out. Microphone-only sessions use a fixed identity without downloading or running a speaker model.

Plain Text contains speech only. Timecodes shows the time and recording source of each passage. In **Speakers**, the default **Reading** layout uses solid speaker colors and keeps Whisper's words and punctuation. Select a timed word to listen from there. During overlapping speech, the word description indicates when its color is estimated from voice activity. Choose **Turns** to see the grouped speaker cards and correct an assignment. Search, copy and TXT export follow the selected layout. A failed or stopped analysis retains saved text and can be retried separately.

All builds use **Nemotron 3 Diarization Q8 with NeMo-Speech.cpp 0.3.0**. Speaker count is automatic.

| Build | Speaker analysis devices |
| --- | --- |
| Windows x64 | Vulkan GPU or CPU |
| macOS Apple Silicon (arm64) | Metal GPU or CPU |

The remembered **Speaker analysis device** setting applies to automatic analysis and standalone retry. On Windows, Auto checks discrete GPUs with short local inference and falls back to CPU. Integrated-only systems use CPU. Whisper tries CUDA on NVIDIA before Vulkan. Speaker analysis and local summaries use Vulkan for acceleration. CPU forces CPU even on a GPU-capable computer; GPU requires a compatible device. An inference failure preserves the saved transcript and existing labels. A failed GPU run is not silently retried on CPU: select CPU and retry explicitly.

Packaged builds include the pinned Nemotron model and runtime. The first availability check automatically verifies and extracts the bundled archive into the local component cache, without a download or a setup action in the UI. Later checks reuse the verified cache; repair also uses the bundled archive. Legacy builds without the archive retain the download fallback. System Python, CUDA Toolkit and Hugging Face login are not required for speaker inference. Native overlapping intervals remain acoustic evidence; ambiguous text retains Unknown. The sherpa and Community runtimes, workers and build dependencies have been removed. Their saved results remain readable without reanalysis or deleting user data.

## Preparing speaker release assets

Each `prebuild:assets:*` command runs `python scripts/prepare-nemotron.py <win-x64-cpu|win-x64-gpu|mac-arm64>`. The lock is `scripts/nemotron-assets.json`. Python 3.12 and its standard library are sufficient for acquisition; no gated credentials, pip packages or Python runtime are shipped. Windows preparation enables UTF-8 paths in the executable manifest (Windows 10 1903 or later) and records the modification. macOS preparation preserves executable permissions and copies the upstream dylib aliases as regular files. Runtime libraries stay isolated from Whisper.

Build resources contain manifests, notices and the runtime/model ZIP (about 110 MB CPU, 124 MB Vulkan, 117 MB Metal). `npm run measure:speaker:installer -- win-x64-gpu` produces matched Windows baseline/component installer measurements and enforces the 200000000-byte addition limit. `scripts/verify-speaker-release.py` validates both release manifests and every archive member before upload. The Nemotron components PR workflow prepares each platform and runs `scripts/smoke-nemotron.py` against the extracted archive on its target OS. The smoke check uses only three seconds of generated audio on CPU and, when available, GPU; it is not a performance benchmark.

The hosted macOS workflow explicitly uses `--cpu-only`: the pinned upstream runtime crashes in the VM's paravirtualized Metal driver during inference. CPU and Metal were also checked on a physical Apple M1 with macOS 15.7.3; the user's Metal benchmark processed 2,983.168 seconds of audio in 15.634 seconds. See the acceptance report for scope and results. First-time Metal capability detection can take about a minute while the OS compiles shaders.

See [Nemotron acceptance](docs/testing/nemotron-acceptance.md), [ADR 0008](docs/adr/0008-nemotron-vulkan-speaker-analysis.md), and the historical [Community-1 acceptance](docs/testing/community-1-acceptance.md) for evidence and release checks.

## TypeScript toolchain

Type checking and Electron compilation use TypeScript 7.0.2 through the
`@typescript/native` npm alias. The existing `tsc` commands in `npm run typecheck`
and `npm run build:electron` use this native compiler.

The `typescript` dependency aliases `@typescript/typescript6` for tools that still
need the JavaScript compiler API, including ts-node. This follows
the [TypeScript 7 migration guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/).
Keep both aliases: the compatibility package provides `tsc6`, so it does not
replace TypeScript 7's `tsc` command.

The scoped `application-loopback` override aligns its TypeScript peer dependency
with the compatibility package. Its distributed JavaScript does not load the
TypeScript compiler; its published peer range still requires TypeScript 5.

Run `npm run typecheck`, `npm run lint`, `npm run test -- --run`, and
`npm run build` to validate toolchain changes.

## Linting

`npm run lint` runs Oxlint with type-aware checks powered by `oxlint-tsgolint`.
Rules and exclusions are configured in `.oxlintrc.json`, including the migrated
TypeScript, React, React Hooks, and import checks. CI uses the same command.

`npm run lint:fix` applies available safe lint fixes. `npm run format` is an alias
for this command; it does not format whitespace or sort imports. The former
ESLint Stylistic rules are no longer enforced except for operator placement;
`import/order` is also not enforced. The unsupported
`react/jsx-no-leaked-render` rule and the nursery `react/require-render-return`
rule are also omitted. TypeScript checks cover the
removed strict-mode checks; JSX variable usage is covered by Oxlint's
unused-variable rule. React API deprecations are checked through
`typescript/no-deprecated`.

See the [Oxlint migration guide](https://oxc.rs/docs/guide/usage/linter/migrate-from-eslint)
for rule compatibility details.

## Storybook

Run `npm run storybook` and open [Storybook](http://127.0.0.1:6006). It binds to loopback only and uses the renderer's Mantine theme. The workspace and recorder stories use real components and isolated AppStore instances with demo services, so recording, importing, recognition, and preferences stay inside the story. Playback uses the real WaveSurfer adapter with a generated 12-second WAV tone sequence; transcript text is illustrative.

Use the workspace stories to discuss empty, audio-ready, transcript, long-transcript, processing, and error states. Recorder stories cover ready, recording, and device failure. Add scenarios for UI changes here instead of maintaining a separate mock UI.

The official Storybook MCP addon serves `http://127.0.0.1:6006/mcp` while the development server runs. Project-scoped Codex configuration is in `.codex/config.toml`; load this trusted project in a fresh Codex session after changing that configuration. The server provides component documentation, story preview links, and story tests. Browser control is a separate capability.

Run `npm run test:storybook -- --run` for rendered stories and interaction checks, and `npm run build-storybook` for a static build. The browser tests use installed Microsoft Edge on Windows; on other platforms run `npx playwright install chromium` once. Set `STORYBOOK_BROWSER_CHANNEL` to override the browser channel. Existing Node tests remain under `npm run test -- --run`. Automated story clicks cannot grant browser audio permission; verify Play/Pause with a real click in the preview.

## Build miniaudio loopback helper (Windows)
This project uses a small helper binary for capturing system audio on Windows.

```
cmake -S miniaudio-loopback -B miniaudio-loopback/build
cmake --build miniaudio-loopback/build --config Release
```

The binary is written to `miniaudio-loopback/bin/`.
