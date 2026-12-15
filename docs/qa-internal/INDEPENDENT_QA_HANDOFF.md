# LamaStudio v0.4 independent QA handoff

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
