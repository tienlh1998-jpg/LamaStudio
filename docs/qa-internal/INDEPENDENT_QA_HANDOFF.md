# LamaStudio v0.4 independent QA handoff

**INTERNAL RELEASE CANDIDATE READY — Windows local default.**

Implementation 257807fa1f4576918fb810155f3ee458bd969de4. Branch upgrade/v0.4-audio-engineering. This verdict covers internal QA gates. Independent retest records its own acceptance decision. The application identifies as 0.4.0-dev.

## Verified scope

- Transactional JSON writes use an atomic primary rename. Recovery runs after the Windows writer lock and before the HTTP listener. It resolves owned staged assets, refreshes backups, and writes checksummed commit or rollback receipts. Tests cover partial writes, asset checksum mismatch, stale revision, repeat recovery, and actual process termination followed by server startup. ENOSPC and EACCES are simulated at the storage adapter. Filesystem collision tests use disposable QA directories. [Boundaries and invariants](TRANSACTION_BOUNDARIES.md)
- Edge approved Clean audio and full MP4 separately after technical QC, with final links bound to the encoded hashes. Radio has its independent approval. The 30:50 export has 88,800,000 audio frames, 1080p synchronized video, 1777 Hz cue at 1847.2 s and the cue at 2.2 s in the 5-second preview. All ten fixture input checksums matched. A separate 665-second run also passed. [Long QC](evidence/final-closure/long-cue.json) · [665-second QC](evidence/final-closure/cue.json)
- The first exact-checkpoint full run exceeded the MCP harness timeout under parallel load. The qualification rerun limits test-file concurrency to two and retains the original assertions and per-test deadline. The final full suite, actual MCP stdio including repeated competing/cancelled jobs, Edge transition and recovery, keyboard SRT/settings, and default npm audit provide the release evidence. [Regression](evidence/final-closure/regression.log) · [MCP](evidence/final-closure/mcp-pressure.log) · [Edge](evidence/final-closure/edge.log) · [Keyboard and settings](evidence/final-closure/ux.log) · [Dependency audit](evidence/final-closure/default-audit.json)

## Reproduce

Windows, Node 24.21.0, FFmpeg and FFprobe 9.0.2, and Edge were used for acceptance. The harnesses use disposable data roots and fixture media. Run from the repo root.

```powershell
npm ci
$env:FFMPEG_BIN = (Get-Command ffmpeg).Source
$env:LUMA_ENABLE_ONNX = '0'
npm run check
node --test --test-concurrency=2 tests/*.test.mjs
node --test tests/transaction-journal.test.mjs tests/mcp.test.mjs
node tools/acceptance-rc-transition.mjs
node tools/acceptance-local-capabilities.mjs
node tools/acceptance-album-ui.mjs exports/rc-qa/independent-final --long
npm audit --omit=dev
```

## Qualification limits and production integrity

The default Windows local product is the candidate. Optional ONNX and model-dependent workflows remain NOT VERIFIED and disabled by default. Actual power interruption, physical disk loss and specific screen-reader combinations remain unqualified. A transaction that cannot be classified by its fingerprints blocks startup to preserve evidence. See the [gate register](RELEASE_BLOCKERS.md).

The production album JSON SHA-256 is AEC33EDFB74974908DD600BE841F68A2F203F414BEE3394112E93CEFE03EC134. Track 04 locked WAV SHA-256 is 04A26AE09FD97D4C7CD17B7F4710EAEC0D7A34246286B4195EF3771BC326592A. Both matched the prior checkpoint. Track 04 revision remains b7b2e138-9d02-43dc-a2f8-9ddb46eda795. Approval tests use QA artifacts.

---

## Historical checkpoint records


**INTERNAL RELEASE CANDIDATE BLOCKED**

Version 0.4.0-dev on upgrade/v0.4-audio-engineering. Implementation checkpoint 404e05f7a08470f4e65c5feb0946e40b4441cca2. Baseline retest was 87904a4. This update covers F03, F01 and F05. Prior draft-pair and Advisor evidence remains under evidence/followup. All new processing used synthetic fixtures and an isolated data root.

## F03 — Corrected encoded Radio output and explicit approval

| Fixture | Initial native ebur128 | Gain correction | Encoded final native ebur128 | Result |
| --- | --- | --- | --- | --- |
| 10 s stereo FLAC | −15.4 LUFS / −12.4 dBTP | −0.6 dB, once | −16.0 LUFS / −13.0 dBTP | Technical pass, 480,000 frames at 48 kHz |
| 125 s stereo FLAC | −15.9 LUFS / −12.9 dBTP | None | −15.9 LUFS / −12.9 dBTP | Technical pass, 6,000,000 frames at 48 kHz |
| Peak-limited control, 44.1 kHz mono input | −16.0 LUFS / −1.6 dBTP | None | −16.0 LUFS / −1.6 dBTP | Technical pass, 480,000 frames in the existing 48 kHz stereo album format |
| Silence, 44.1 kHz mono input | No usable gated result | None | No usable gated result | Technical block, audition only, 480,000 frames |

The reference is native ebur128 on decoded delivery bytes. The threshold remains −16 ±0.5 LU and ≤−1.5 dBTP for these cases. There is at most one constant-gain correction, bounded to ±2 dB, with 0.1 dB predicted true-peak headroom. The candidate is independently encoded and checked for actual loudness, true peak, frame count, rate and channels. The correction cannot invoke another limiter. A rejected candidate leaves the initial encoded audition available with a reason. The pre-existing master stage still supplies its normalization and filter diagnostics. The peak fixture exercised its existing dynamic mode, with no additional calibration. The 10 s and 125 s renders were linear. Their source hashes matched before and after.

The short corrected artifact measured −16.07 LUFS / −12.99 dBTP in the explicit loudnorm unity control. The pre-correction artifact remains at evidence/followup/radio-10.flac, SHA-256 538a99c5a07bed1fc317e700d82edab76a9797a303954020ac63e69f84685760. The newly corrected byte stream has SHA-256 6e1eaf2dc65d2396561d74099b524211084dc417172bec44bc4faf4e241df018. The manifest contains the PCM hashes and the long case hash. [Corrected short FLAC](evidence/close-87904a4/radio-10.flac) · [Meter manifest and source hashes](evidence/close-87904a4/radio-meters.json)

Radio is served as audition until an explicit approval. The local approval route checks technical QC, album revision and the encoded SHA-256. The final download is bound to that hash. Edge verified that final is blocked before clicking the approval control and works after. The stdio/HTTP test also verifies restart persistence and QC approval metadata. No QA approval was applied to production. [Edge log](evidence/close-87904a4/close-edge-final.log)

## F01 — Reconciliation and fault injection

Terminal job records must commit before output is served. A live terminal-write failure exposes reconciliation_required without result URLs. After a restart, a prior running record is interrupted. An MCP scope write failure prevents delivery and leaves the original request reserved. Replays of recorded results keep their earlier job/asset ID. For a reserved request with unknown outcome, retrying the same ID conflicts instead of repeating work. For requests with IDs, audit intent and outcome bracket dispatch/result recording. Local lock/adopt report reconciliation if commit succeeded and the outcome audit failed.

The integration test replaced the job terminal record with a directory, and separately replaced the MCP scope directory with a file. Both jobs were withheld from the download route. The scope fault left the request ID non-replayable. A separate audit fault blocked Radio approval and the final download. The discard-work endpoint accepts explicit confirmation only for an inactive, interrupted or reconciliation-required album job. It targets its work subdirectory. The test removed a synthetic partial file while preserving the completed but withheld output checksum. The test also verifies regular interrupted and completed job retrieval across restart. [Targeted log](evidence/close-87904a4/close-targeted-final.log)

One writer per data root is the supported assumption for these checks. Cross-record atomicity and unattended recovery are outside this pass. If an adopt or lock commits but the outcome cannot be recorded, reconcile the source/album revision and file inventory before retrying. No automatic re-adopt, re-lock or interrupted render. A simultaneous loss of scope and lifecycle storage still requires local inspection.

## F05 — Default installation

ONNX and adm-zip are absent from the root lockfile. ONNX is isolated in optional-onnx and can load only when LUMA_ENABLE_ONNX=1. The standalone optional package keeps its pinned dependencies and is **NOT VERIFIED**. No weights or optional binaries were installed for this retest. Default media workflows used FFmpeg 9.0.2 on PATH.

A fresh npm ci in an isolated copy installed 113 packages. npm audit --omit=dev reported zero vulnerabilities for the default lockfile. Local npm blocked the ffmpeg-static install script under its existing script policy. The FFmpeg through PATH workflow passed the clean smoke. Verified host was Windows with Node 24.21.0 and Edge. [Install log](evidence/close-87904a4/close-install.log) · [Default audit JSON](evidence/close-87904a4/default-audit.json) · [Clean smoke](evidence/close-87904a4/close-clean-smoke.log)

## Reproduction and residual gates

```powershell
npm ci
$env:FFMPEG_BIN = (Get-Command ffmpeg).Source
npm audit --omit=dev
npm run check
npm test
node --test tests/mcp.test.mjs tests/rc-workflows.test.mjs
node tools/acceptance-rc-transition.mjs
node tools/acceptance-radio-meters.mjs exports/rc-qa/independent-radio-retest
```

The full regression recorded 53/53, targeted final 6/6, Edge passed the manual Radio path and draft-pair regression. [Full regression](evidence/close-87904a4/close-regression-final.log) · [MCP setup](../integrations/MCP_SETUP.md)

The internal verdict remains blocked for broader recovery/sign-off and previously open scope. In particular, optional ONNX legacy behavior with actual models needs a separately qualified dependency and execution path if retained as a release gate. Multi-process/cross-record recovery is unverified. Existing draft-history, Advisor burst-localization and broader accessibility/capacity limitations still apply. Radio approval in this checkpoint covers the album audio output only.

Production album JSON SHA‑256 before and after was AEC33EDFB74974908DD600BE841F68A2F203F414BEE3394112E93CEFE03EC134. Track 04 WAV SHA‑256 was 04A26AE09FD97D4C7CD17B7F4710EAEC0D7A34246286B4195EF3771BC326592A, locked version b7b2e138-9d02-43dc-a2f8-9ddb46eda795. The production album was read-only. No mastering, render, purchase, merge, push or publish.

## Local default UX checkpoint after cd9dcab

Implementation 1a0e72d. Scope covers runtime-dependent UI and matching capability validation. The default run keeps ONNX disabled. Stem separation, vocal-stem QC and auto-alignment show the capability reason and block submission. The UI distinguishes disabled runtime, a requested runtime that failed to load, a working runtime without the required model, and an optional runtime with a model whose workflow has not been independently verified. Catalog, project editor, source QC and machine settings use the same capability language. Manual timing, DSP, Album Studio, Radio and export remain available.

### Start on Windows

Install Node.js 20 or newer and put FFmpeg and FFprobe on PATH. In PowerShell, use one LamaStudio process per data directory. For QA, point the process at a separate data and config directory.

```powershell
npm ci
$env:FFMPEG_BIN = (Get-Command ffmpeg).Source
$env:LUMA_ENABLE_ONNX = '0'
$env:LUMA_DATA_DIR = Join-Path $PWD 'exports/local-qa/data'
$env:LUMA_CONFIG_DIR = Join-Path $PWD 'exports/local-qa/config'
npm start
```

Open http://127.0.0.1:4173. If a write spans job, request, scope or audit records and becomes interrupted or requires reconciliation, inspect the source/album revision, job staging and published artifacts before retrying. Keep one writer for the directory. Optional ONNX and model-dependent workflows remain NOT VERIFIED and are disabled by default. Downloading weights alone does not enable the runtime.

### Verification

Run npm run check and node tools/acceptance-local-capabilities.mjs. Edge used the real default backend and a synthetic take/project/album. The test observed no model job submission from the default UI, verified HTTP rejection of direct align and vocal QC, and exercised access to manual timing, source DSP, Radio selection and Export. Alternate health responses exercised the missing-model and optional-unverified states without invoking ONNX. Prior Radio render and approval evidence at cd9dcab still applies. This checkpoint did not rerun the full DSP suite or enable a model.

Production album JSON and locked Track 04 WAV retained the SHA-256 values above. Internal release verdict remains BLOCKED.

## Core implementation checkpoint after a89ee57

Implementation d55a7a7fd17218bfd45c3f9fb5415faa2221d62a. The active verdict remains **INTERNAL RELEASE CANDIDATE BLOCKED**. The [active blocker register](RELEASE_BLOCKERS.md) replaces earlier intermediate blocker descriptions. Optional ONNX and model workflows still have a separate NOT VERIFIED result. Manual timing, karaoke render, analysis, mastering and album delivery remain core.

### Core reliability and recovery

The project/source/album primary rename is the publication point. A failed primary rename cannot put a new uncommitted revision in the recovery copy. A source deletion that cannot refresh the recovery copy retains WAV bytes. Tests cover both branches, reopening with a new store, recovering a damaged primary, checking the snapshot checksum, and preserving damaged metadata. Album Studio opens a checksummed snapshot read-only, requires explicit restore before editing or rendering, and validates its locked audio references. Windows uses an OS-owned named pipe for the canonical workspace to reject the second writer and release ownership after process exit. Locked audio, take uploads, version renders and delivery files flush before publishing metadata or terminal status.

MCP and UI use the same services. The stdio harness checks invalid/missing token, scope, revision, cancellation and cleanup, denied unapproved adopt/export, interrupted or completed jobs after restart, durable request replay, and recorded asset/track IDs at adopt/lock intent. It traverses actual tonal plan, validation, safety, preview, render, delta, manual approval and verified download. It also analyzes a locked version end-to-end and checks the album comparison profile reads measured full-file data. The locally generated karaoke MP4 download remains byte-identical after server restart. An explicit approval for an earlier Radio revision remains bound to its bytes and is now marked stale in QC when the album revision changes.

Remaining core blocker: separate files still carry committed source/album state, asset inventory, request outcomes and audit records. Fault injection demonstrates individual recovery paths and fail-closed job publication. It does not establish automatic recovery for compounded filesystem failures. Qualify the cross-record commit/rollback design in a disposable fault-test workspace before release. A boot-time rollback or a simultaneous loss of primary and backup cannot be validated by corrupting production files.

### Full-browser album and technical QC

| QA output | Duration | 1777 Hz cue position | Format |
| --- | --- | --- | --- |
| Continuous WAV | 1850.000 s | 1847.2 s | 48 kHz stereo, signed 24-bit PCM, 88,800,000 frames |
| Full MP4 | 1850.000 s | 1847.2 s | 1920×1080 H.264 at 24 fps, 48 kHz stereo AAC |
| Region MP4 | 5.000 s, album 1845–1850 s | 2.2 s | 1920×1080 H.264 and stereo AAC |

Both MP4 streams start at zero and their durations match. Full decoded WAV measured −23.7 LUFS, −14.7 dBTP, LRA 0.1 LU, RMS −25.97 dBFS and displayed DC offset 0.000000. Ten input hashes were unchanged. The timed render stage was 184.388 seconds. A process sample during encoding recorded FFmpeg peak working set around 652 MiB and Node around 126 MiB up to the observation. It is not the whole-run memory maximum. Karaoke and shorts regressions decoded at 1.000 s and 0.666667 s. [Cue and hashes](evidence/core-d55a7a7/long-cue.json) · [Album QC](evidence/core-d55a7a7/long-album-qc.json) · [MP4 streams](evidence/core-d55a7a7/album.mp4.probe.json) · [WAV measurements](evidence/core-d55a7a7/long-wav-meters.txt) · [Resource snapshot](evidence/core-d55a7a7/resource-sample.json)

Edge also checked Escape and focus return, draft take/version selection and pre-render playback, stale listening notes, Radio explicit approval and album recovery. Clean install with the optional capability disabled and FFmpeg on PATH passed its smoke test. The default audit returned zero advisories. Simulated insufficient disk preflight returns 429 with no output. In-flight disk exhaustion and severe pressure under repeated cancellations still need qualification on a disposable volume.

### Reproduce and safety evidence

```powershell
npm ci
npm run check
npm test
node --test tests/write-recovery.test.mjs tests/rc-workflows.test.mjs tests/mcp.test.mjs
node tools/acceptance-local-capabilities.mjs
node tools/acceptance-rc-transition.mjs
node tools/acceptance-album-ui.mjs exports/rc-qa/independent-long --long
npm audit --omit=dev
```

Windows with Node 24.21.0, FFmpeg/FFprobe 9.0.2 and Edge. [Automated regression](evidence/core-d55a7a7/product-checkpoint.log) · [Targeted recovery and MCP](evidence/core-d55a7a7/product-target-verified.log) · [Browser recovery and mastering](evidence/core-d55a7a7/product-checkpoint-edge.log) · [Clean smoke](evidence/core-d55a7a7/product-clean-smoke.log) · [Default audit](evidence/core-d55a7a7/default-audit.json)

Production album JSON SHA-256 AEC33EDFB74974908DD600BE841F68A2F203F414BEE3394112E93CEFE03EC134 and Track 04 WAV SHA-256 04A26AE09FD97D4C7CD17B7F4710EAEC0D7A34246286B4195EF3771BC326592A matched before and after. Track 04 remains version b7b2e138-9d02-43dc-a2f8-9ddb46eda795. Production audio and artistic decisions were outside the QA runs.
