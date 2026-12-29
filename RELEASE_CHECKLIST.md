# FineListener release checklist

Copy this checklist into the release issue for each candidate. Record the version, commit, workflow run, tester, date and links to evidence. Use disposable profiles and non-sensitive samples. Mark each cell **pass**, **fail** or **blocked** and link failures to issues. Leave untested cells open.

## Candidate

- [ ] Confirm the reviewed commit, version in both npm files, download names and links in README, INSTALL and release notes. Check the intended stable or prerelease designation.
- [ ] Run the [Release workflow](.github/workflows/release.yml) manually on the candidate branch. Confirm typecheck, lint, unit and staging tests, packaged builds and native smoke checks. Review the staged `release-assets` artifact.
- [ ] Measure paired Windows installers as required by [ADR 0008](docs/adr/0008-nemotron-vulkan-speaker-analysis.md). Run `npm run measure:speaker:installer -- win-x64-gpu` with the Windows build assets prepared. Record baseline, bundled Setup and installed directory sizes. Adding speaker components must increase Setup by at most 200,000,000 bytes.
- [ ] Review the licenses and notices shipped with each build, including the audio tools, models, native runtimes and GPU libraries. Check that they match the actual bundled versions.
- [ ] For stable distribution, verify the trusted Windows publisher signatures on Setup and the app. Verify Developer ID signing, notarization and Gatekeeper acceptance on macOS. Record any missing credentials or failed checks as blockers. The current beta has unsigned Windows builds and an ad-hoc signed, unnotarized Mac build.

## Packaged application

Record OS version, hardware and driver versions for each column. Test the actual installers on clean machines, including a Windows system without a GPU driver and physical GPU and Apple Silicon hardware for acceleration. Repeat affected checks when artifacts change. Use the same Windows installer across NVIDIA, AMD, integrated-only, hybrid and driverless systems. Record real hardware separately from simulations.

| Test and expected result | Windows x64 (CPU path) | Windows x64 (GPU path) | macOS arm64 |
| --- | --- | --- | --- |
| Verify SHA-256, install offline, start from the installed location and open a session. Also launch the extracted Mac ZIP. | | | |
| Upgrade separately from the previous Windows CPU and GPU editions, and from the previous Mac build. Reopen a backed-up test session and compare audio, labels, transcripts, summaries and settings. | | | |
| Deny then grant recording permissions. Confirm a useful recovery path and record microphone, system audio and both sources together. | | | |
| With network disabled and a fresh profile, import audio, play, pause, seek and select a segment. Transcribe with bundled Whisper and check speaker labels on mixed audio. | | | |
| Interrupt a disposable recording, restart and recover playable audio. Confirm unrelated sessions are intact. | | | |
| Close the window and, in a separate run, quit during recording. Repeat while starting and stopping. Confirm capture ends, the session is saved exactly once and audio plays after reopening. On macOS, reopen the workspace without quitting and verify recording works again. | | | |
| Check CPU processing and each supported acceleration path. Confirm CPU startup without a compatible GPU and retry failed speaker analysis without losing text. | | | |
| Interrupt and retry optional model downloads. Restart offline and use the downloaded Whisper model and summary model. Stop and continue an eligible summary. | | | |
| Open the exported TXT and Obsidian Markdown. Compare text and timestamps, edit the note externally and verify exporting a new copy preserves edits. | | | |
| Cancel deletion, then confirm deletion of disposable playing and paused sessions. Check the original import and other sessions remain readable. | | | |
| Uninstall and reinstall. Confirm saved sessions, settings and independent exports survive. | | | |

See the [speaker checks](docs/testing/nemotron-acceptance.md) and [summary checks](docs/testing/recording-summary-acceptance.md) for detailed scenarios.

## Publication

- [ ] Review outstanding failures and blockers with the maintainer. Confirm the release commit before authorizing a tag build.
- [ ] Inspect the tag workflow's **draft**. Match the tag to the approved commit and version. Check release notes, prerelease flag, the single Windows Setup, Mac DMG and Mac ZIP, speaker manifests and archives, INSTALL.md and SHA256SUMS.txt.
- [ ] Download the draft files and verify every listed checksum. Compare the final artifacts to the builds tested above and repeat checks for changed binaries. Confirm signatures on the final downloads.
- [ ] Record explicit maintainer approval, date and exact candidate before publishing manually.
- [ ] After publication, verify anonymous downloads and checksums from the public links, including component downloads. Record the public release URL and any follow-up issues.
