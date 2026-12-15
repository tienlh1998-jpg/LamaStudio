# LamaStudio v0.4 independent QA handoff

**INTERNAL RELEASE CANDIDATE BLOCKED.** This checkpoint provides a reproducible starting point. Final release acceptance belongs to independent QA.

## Checkout and environment

- Product target is LamaStudio v0.4. Package metadata remains 0.3.0.
- Branch `upgrade/v0.4-audio-engineering`. Source checkpoint `38a7c46375b7b662021a865caba2a29050d31669`. The documentation commit adds this handoff and small test evidence files.
- The workspace was clean after the source checkpoint. QA renders, application data and dependency caches are local ignored artifacts. No push, merge or publish.
- Tested on Windows with Node 24.21.0, FFmpeg/FFprobe 9.0.2 and Microsoft Edge. No model weights were available for model-dependent coverage.

## Install and start

Install Node 20+, FFmpeg/FFprobe with the required encoders and filters, and Edge or Chrome. Install the locked dependency tree in a separate QA checkout. Use a dedicated data/config directory on every manual QA launch.

```powershell
npm ci
$env:LUMA_DATA_DIR = Join-Path $PWD 'qa-scratch/data'
$env:LUMA_CONFIG_DIR = Join-Path $PWD 'qa-scratch/config'
$env:PORT = '4173'
npm start
```

Open http://127.0.0.1:4173. See the [MCP setup](../integrations/MCP_SETUP.md) for token and UUID scoping. For the automated MCP case use the test command below. Audit and approval persist across restart. Current job handles can expire across restart.

## Architecture and verified scope

| Area | Behavior verified |
| --- | --- |
| Backend analysis and Advisor | FFmpeg decode and signal meters, native-channel PCM metrics, conservative decisions, explicit optional trial plan. |
| Source versions and MCP | Local API and stdio bridge use the same services. Version approval precedes lock/adopt. Selected operations have JSONL audit entries. |
| Album Studio | Draft roster and locked snapshots, locked pair preview with gap, fades, stereo/mono and matched A/B, byte-identical track download, chapter-based lossless and video export. |
| Clean and Radio | Separate outputs and optional EQ/dynamics preset. Retains both loudness checks and displays a warning for missed Radio target. |

See [architecture](../upgrade/ARCHITECTURE.md), [feature matrix](../upgrade/FEATURE_MATRIX.md), [MCP report](MCP_TEST_REPORT.md), [security findings](SECURITY_REPORT.md), and [known limits](KNOWN_LIMITATIONS.md).

## Reproduction and fixtures

```powershell
npm run check
npm test
node --test tests/advisor.test.mjs
node --test tests/mcp.test.mjs
node --test tests/rc-workflows.test.mjs
node tools/acceptance-rc-transition.mjs
node tools/acceptance-album-ui.mjs exports/rc-qa/independent-album
```

The tests generate temporary fixture WAVs. Advisor exercises ten cases including silence, drift/harmonic ambiguity, persistent tone, hard clipping, DC and stereo imbalance. The browser transition harness uses two sine clips. Clean/Radio tests use two inputs deliberately separated by 5 dB. The long export suite generates 10 tracks for a 30-minute timeline. The separate browser album harness generates nine 67-second tracks and one 62-second track, including the 1777 Hz cue at 662–664 s. The browser harness also produces a karaoke render and a short.

Final automated count was 52 passed, no failed or skipped. Separate Edge runs passed the draft/transition/download test and the 10-track cue workflow. Automated success does not close the Radio QC warning or the independent release gates. See [execution log](TEST_EXECUTION_LOG.md), [regression report](REGRESSION_REPORT.md), [regression output](evidence/regression.log), [transition output](evidence/browser-transition.log), [cue evidence](evidence/album-ui-acceptance.json), [full QC and checksum inventory](AUDIO_VIDEO_QC_REPORT.md) and [timings](PERFORMANCE_REPORT.md).

Local heavy outputs and the original probe JSON are under `exports/rc-qa/full-album-retry/`. Generate fresh outputs in the independent checkout with the command above. Compare duration, timeline, stream sync and cue assertions. SHA-256 records identify the retained artifacts from this host.

## Production integrity

Album JSON SHA-256 before/after `AEC33EDFB74974908DD600BE841F68A2F203F414BEE3394112E93CEFE03EC134`. Track 04 is still version `b7b2e138-9d02-43dc-a2f8-9ddb46eda795`, locked WAV SHA-256 `04A26AE09FD97D4C7CD17B7F4710EAEC0D7A34246286B4195EF3771BC326592A`. Track 03 has no verified WAV for the selected take. Conduct acceptance using isolated assets. Production mastering and artistic decisions remain outside this run.

## Independent acceptance gates

- [ ] Reproduce clean install, startup, no token/invalid token behavior, and scoped MCP use.
- [ ] Reproduce 52 automated checks and both browser harnesses. Verify source hashes and source, version, approval and album state.
- [ ] Confirm decision and optional trial behavior on independent controls and realistic audio types.
- [ ] Verify durable audit and job recovery, interrupted-write handling and security dependency remediation.
- [ ] Verify draft comparison, integrated album quality profile, persisted comparison notes and accessible controls.
- [ ] Confirm both Radio measurements on representative long program material, complete mastering approval and individual processed export acceptance.
- [ ] Exercise legacy rendering and actual-model paths, keyboard navigation, constrained disk, cancellation and sustained load.
- [ ] Resolve or accept each item in the [blocker register](RELEASE_BLOCKERS.md) and record independent sign-off.

Supporting records include the [QA plan](MASTER_QA_PLAN.md), [test cases](TEST_CASES.md), [findings](FINDINGS_REGISTER.md) and [root cause analysis](ROOT_CAUSE_ANALYSIS.md).
