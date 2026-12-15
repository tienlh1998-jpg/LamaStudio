# Progress

- Re-ran the existing foundation checkpoint and confirmed all 15 tests before implementation. Renamed the old report to [Foundation checkpoint](CHECKPOINT_FOUNDATION.md).
- Fixed residual reference-analysis cutoff reference. Added source-coordinate region analyses, bounded spectrograms, metric provenance, audio format policy and FFmpeg capability discovery.
- Registered and fixture-tested 18 audio effects. Added chain editor, bypass, revision-aware full versions, region preview, A/B, local preset and measured de-hum evidence.
- Integrated MCP using the official SDK and a token-authenticated localhost bridge over the same application services. Added scopes, tool schemas, revision checks, retry IDs and independent approval.
- Added manual, rule-based and external-agent workflows. Built the album workspace, locked snapshots, long streaming render, sample-based chapters, separate Clean and Radio processing, and optional 1080p audio-reactive video.
- Verified browser workflows and the prior karaoke/shorts path with fixtures. The synthetic ONNX Add graph passed on CPU and DirectML. Omni CTC, HT-Demucs and production listening require assets that were not available.

- Added sequential batch rendering of a saved restoration preset across explicitly selected sources. Existing approval and album locks remain independent.
- Added selectable MP4 preview regions to Album Studio and the MCP album job. Fixed waveform timestamp rebasing and full export duration.
- Completed [ten-WAV UI acceptance](ACCEPTANCE_UI.md) with source integrity, a late cue in all required outputs, and a karaoke/short regression.

## Precision tonal restoration

Replayed Đêm Ba Mươi through HTTP and actual stdio MCP. Both decoded outputs match. Preserved source, PoC and isolated replay artifacts. See [TEST-LAMA-001](TEST-LAMA-001-END-TO-END.md).

## v0.4 internal QA checkpoint

Completed the isolated advisor, MCP restart, effect chain, draft, locked transition and long audio/video fixture runs. Follow current status in the internal test execution log.

## Current core continuation

- Moved recovery snapshot refresh after the primary metadata commit, and kept media intact when a rollback snapshot still references it. Added album metadata recovery and a Windows per-data-root writer lock.
- Exercised storage failure injection, real MCP trial and restart, draft version playback, historical listening notes, explicit recovery and Radio final download.
- Reverified cue exports on isolated fixtures. The [handoff](../qa-internal/INDEPENDENT_QA_HANDOFF.md) links measured evidence and open release gates.
