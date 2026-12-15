# LamaStudio v0.4 continuation report

The upgrade retains the native Node HTTP app, existing audio and video services, browser UI, ProjectStore and SourceStore. This checkpoint implements the local restoration chain, MCP orchestration and Album Studio. Application version metadata stays at 0.3.0 until a release decision.

## What works

- Audio policy selects explicit WAV 16-bit, WAV 24-bit, WAV Float32 or FLAC 24-bit output. New source versions preserve the source rate and layout. Legacy quick join and denoise retain their compatibility format. Older project and source JSON remains readable.
- Audio analysis and reference analysis use full-file statistics. Region analysis uses source coordinates and reports the exact requested interval separately from sampled spectrum and spectrogram coverage. Spectrograms are limited to tiles of at most 60 seconds. Per-metric classification includes measured, estimated, heuristic and unknown.
- Nguồn nhạc → Xử lý & Version → Chuỗi hiệu ứng supports 18 effects, bounded parameters, reorder, add/remove, bypass, one saved local preset, undo, load previous versions, region analysis, region preview and full render. The preview measures its input and output for level-matched A/B. Version approval stays in the source workspace.
- The rule-based advisor consumes a saved report. It exposes evidence and a proposed effect for detected mains-frequency hum, with a keep-original default. An external AI agent can consume the same reports and render custom validated chains through MCP.
- Album Studio locks copies of approved versions, supports track order, per-track targets, fade, gap and crossfade, and renders WAV or FLAC. The album policy explicitly stages 48 kHz stereo audio. Clean Master keeps per-track dynamics unless targets are requested. Radio Edition masters a separate float Clean mix toward -16 LUFS. Chapter timing uses staged sample frames and is checked against encoded audio duration. The UI can audition exact transition points from the rendered album. Album video provides an optional image, 1080p waveform, album title and chapter-specific now-playing text.

- Continuation after cf11ef9 adds a batch command in Nguồn nhạc. Save the auditioned chain as a preset, then select one or more sources with exactly one eligible take each. The command runs the existing revision-checked version job for each source and stops on the first failure or cancellation. Each result requires separate approval.
- Album Studio can export a full MP4 and a separate 0.5–60 second MP4 preview from the same verified album audio. Preview offsets use the album timeline, with chapter captions rebased to clip time. The video renderer rebases waveform timestamps and caps the output at the verified audio duration.

## Verification

`npm run check` passed and `npm test` passed 43/43 with Node 24.21.0 and FFmpeg 9.0.2. The bundled binary was absent on this host, so the application exercised its PATH fallback. Edge browser smoke covered region spectrogram, effect preview/A-B, version approval, album lock and FLAC plus MP4 output. A separate karaoke/short fixture exercised the original renderer. The ONNX Add graph executed correctly on CPU and DirectML, confirmed by per-provider profiler records. The 10-track FLAC test produced 30 minutes 21.5 seconds and ran in about 45 seconds with the other test suites active. A separate short sample exercised the album video renderer. See [Release readiness](RELEASE_READINESS.md) for items awaiting validation.

The [ten-WAV UI acceptance](ACCEPTANCE_UI.md) verified batch restoration, per-source approval, album locks, source checksums, a full WAV and MP4 of 665 seconds, and a five-second preview starting at 11:00. All three outputs contain the 1777 Hz cue at the expected offset. Karaoke and shorts also decoded successfully after this run.

## Dependencies, security and storage

Direct dependencies added are the official MCP SDK 1.32.2 and Zod 4.6.7. Existing FFmpeg and ONNX versions were kept. `npm audit --omit=dev` reports high-severity adm-zip and moderate onnxruntime-node findings in the existing tree. The reviewed adm-zip findings concern archive extraction and allocation. In the installed ONNX package, adm-zip is used in the optional installer’s archive handling. The app’s project package importer has its own implementation. npm proposes onnxruntime-node 1.31.1, which depends on adm-zip ^0.6.0. A version and lockfile review plus actual model regression testing are still required before adopting it. [Archive extraction advisory](https://github.com/advisories/GHSA-vwc7-r8mq-g2x9) · [Allocation advisory](https://github.com/advisories/GHSA-7q85-xj36-vmfc)

Source steps add schemaVersion and enabled fields when saved anew. Analysis reports include coverage and provenance. Albums use `data/albums/<id>/album.json` and preserve locked audio snapshots under that album’s `tracks` directory. Removing a track from the sequence leaves its snapshot on disk. Album/preview artefacts use the existing jobs root. Source/project schemas need no bulk migration.

## Install, configure and roll back

Install with `npm ci`, then run `npm start`. If necessary, set `FFMPEG_BIN` to a local FFmpeg executable. Enable external orchestration using [MCP setup](../integrations/MCP_SETUP.md) and review [MCP security](../integrations/MCP_SECURITY.md).

For rollback, use a separate checkout at efb4028 or e9088378478001043277aa81dce613e94fe0c445 and use a copy of the original workspace data. Legacy code should not edit sources containing new effect types. Keep album snapshots and reports with the newer checkout. No database migration or release was applied.

## Remaining limits

Each step can be restricted to a source-coordinate interval with 10 ms linear crossfades at its boundaries. Region preview renders the selected crop, so long-memory effects and loudness normalization can respond differently from a full render. The effect editor has one named-by-purpose local preset slot and an undo stack within its dialog. Model inference, full album video performance, and final album listening remain unverified. Album intro/outro, 4K, a multi-provider AI UI, advanced telemetry such as integrated loudness trend, and broader album authoring tools through MCP are outside this checkpoint. No source WAV from the production album was supplied.

## Precision tonal restoration

The [real-file TEST-LAMA-001 replay](TEST-LAMA-001-END-TO-END.md) passes HTTP and MCP rendering at Q=200, −3 dB. Both replay files are PCM-identical and within 1 LSB of the previous CLI PoC. This verifies the application path. Artistic approval remains separate.

## v0.4 internal QA checkpoint

Current finding is INTERNAL RELEASE CANDIDATE BLOCKED. See the independent QA handoff for the verified scope, evidence and open gates.
