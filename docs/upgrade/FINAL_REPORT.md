# Checkpoint report

This checkpoint covers baseline verification and selected Audio Processing Foundation and audio analysis changes on branch upgrade/v0.4-audio-engineering. It is not a v0.4 release.

## Architecture and compatibility

Native Node HTTP, the existing frontend, FFmpeg, project/source stores and model integrations remain in place. Mastering verifies encoded output before publishing it. The analysis report adds coverage metadata without migrating past reports. Source version intermediates use float WAV, and new WAV 24-bit versions retain their source rate and layout. Existing versions and project files require no migration. Standalone legacy denoise and quick join retain their existing formats. No npm dependency or storage schema changed.

## Setup and use

Install with npm ci. If npm blocks the bundled FFmpeg installer and FFmpeg is already installed, set the executable for the current PowerShell session with:

```powershell
$env:FFMPEG_BIN = (Get-Command ffmpeg).Source
npm start
```

In Công cụ → Kiểm tra chất lượng, select a local file and run analysis. In Chuẩn hóa âm lượng, select target, true-peak ceiling and format, then render. The panel shows before/after measurements and measured target deviation.

## Verification

- npm run check passed. npm test passed 15/15 using system FFmpeg 9.0.2. The existing suite was rerun after the source-version output adjustment and passed 11/11.
- The 601-second mono fixture retained the exact output sample count and source SHA-256. The 602-second analysis fixture covered the full file and sampled its end. Tests cover stereo, silence, cancellation, existing-output protection and four formats.
- HTTP upload, job polling and download succeeded for each format. At a target of -16 LUFS, the stereo-independent mono tone smoke measured -16.05 LUFS and -12.31 dBTP in all four files. Edge passed the quality analysis and FLAC export workflow.
- The full suite took about 23 seconds in the test run. The long-master test took about 19 seconds. No throughput claims for production projects or concurrent workloads.
- npm audit reported moderate and high findings in the existing ONNX dependency tree. No dependency update was applied. The app reported CPU and DirectML as configured providers, but model inference on either remains unverified.

## Remaining release work

Full metric provenance, region controls, restoration registry, effect-chain editing, AI Engineer, MCP and Album Studio are pending. MCP clients cannot be configured yet. There has been no album render, Track 04 restoration or listening acceptance. The ten actual WAVs are needed for music acceptance. The analysis spectrogram covers at most the first 60 seconds. The legacy join limit remains eight inputs.

Keep this as a development checkpoint. To run the baseline without altering the upgrade checkout, clone the same repository separately at e9088378478001043277aa81dce613e94fe0c445. Before using either build with production content, keep the existing data folder and backups.
