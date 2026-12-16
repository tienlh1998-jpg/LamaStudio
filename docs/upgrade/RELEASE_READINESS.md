# Release readiness

Current verdict is **INTERNAL RELEASE CANDIDATE READY** for Windows local v0.4 default. The earlier checkpoint results below are historical. See the [current release gates](../qa-internal/RELEASE_BLOCKERS.md).

| Scope | Status | Evidence |
| --- | --- | --- |
| Baseline compatibility | PASS | Initial 15-test checkpoint passed before changes. Existing backup, source recovery, cleanup, denoise and repair regression tests run in the final suite. |
| Audio Foundation | PASS | 601-second master preserves sample count, rate, mono layout and input hash. 602-second analysis reaches the end. Four formats, cancellation, silence, independent measurement and output protection tested. |
| Region measurements | PASS | Target-only analysis and 0.2–60 second spectrogram regions render through the same service; report includes coordinate coverage and provenance. |
| Restoration and chain | PASS | 18 registered effects rendered on a stereo fixture. The regional gain regression checks dry samples, exact duration and both tapered boundaries. De-hum reduced the 50 Hz fixture component by over 10 dB while the 440 Hz component stayed within 0.25 dB. |
| Preview and A/B | PASS | Edge opened the processing workspace, rendered a region, switched A/B and committed a version. A/B preserves the playhead and attenuates to the quieter measured preview. |
| Advisory | WARNING | Rule-based advisor and external agent workflow available. No bundled LLM provider. The heuristic advisor currently proposes a light de-hum plan when the evidence supports it. |
| MCP | PASS | Local SDK handshake, tool list, real rendering, JSON schema, polling, cancellation, idempotency, forbidden sources, junction denial, revision checks, approvals and album rendering tested. Codex CLI parsed the configuration. |
| Album audio | PASS | Ten-track UI WAV fixture of 665.000 s with source checksums and cue verification, plus the prior ten-track FLAC fixture of 30:21.5. Radio Edition and locked source revision exercised through MCP. |
| Album video | PASS | Edge UI exported full 1080p MP4 of 665.000 s and a 5.000 s preview from 660–665 s. The 1777 Hz cue was present in both outputs at the expected timestamp. See [UI acceptance](ACCEPTANCE_UI.md). |
| Karaoke, video and shorts | PASS | Edge rendered a karaoke-mode fixture, then FFmpeg produced a decodable 9:16 short with audio. |
| Dependency audit | WARNING | Existing ONNX installer tree retains two npm audit findings. No engine upgrade verified with real models. |
| ONNX runtime CPU and DirectML | PASS | The synthetic Add graph returned the expected value on both providers. Profiler recorded CPUExecutionProvider and DmlExecutionProvider. |
| Omni CTC and HT-Demucs inference | NOT VERIFIED | Model weights are absent. The synthetic graph validates the runtime path. |
| Artistic acceptance | PASS for TEST-LAMA-001; pending for the rest of the album | The user approved the MCP restoration of Đêm Ba Mươi after listening to A/B. The remaining tracks still require listening and approval. |
| Expanded roadmap | DEFERRED | Optional Python DSP, VST3, local/cloud LLM provider, remote MCP and broader editor integrations. |

No production release is proposed in this checkpoint. Preserve the model and artistic validation gates when deciding whether to promote this branch.

## Precision tonal restoration

Real-file selective restoration passes registry, service and MCP execution. The existing model, dependency and artistic acceptance gates remain. See [TEST-LAMA-001 evidence](TEST-LAMA-001-END-TO-END.md).

## v0.4 internal QA checkpoint

Current internal candidate status is BLOCKED. Refer to the independent handoff and blocker register. The production album remained read-only during this checkpoint.

## v0.4 current reliability and core gate

Core scope remains bound to the release criteria in the master prompt. Latest results separate tested single failures from unresolved cross-record and storage failures. Windows now enforces a single local writer for the canonical data directory. Project and source recovery tests prohibit publishing an uncommitted revision through backups. Album Studio can explicitly restore checksummed metadata, retaining the damaged metadata as evidence. Radio corrected delivery and approval, note history, and the actual MCP Advisor trial have fixture evidence. Optional ONNX stays disabled and unverified.

**INTERNAL RELEASE CANDIDATE BLOCKED.** Use the current [blocker register](../qa-internal/RELEASE_BLOCKERS.md) and [handoff](../qa-internal/INDEPENDENT_QA_HANDOFF.md) for active status. The table above retains historical results.

## Final release blocker closure after 679359f

**INTERNAL RELEASE CANDIDATE READY** for the Windows local v0.4 default scope. The release evidence covers write-ahead recovery after actual process exit, simulated storage faults, recorded commit/rollback outcomes, scoped MCP, and independent approval of encoded Clean, Radio and full MP4. Edge verified 30:50 delivery and matching source hashes. Optional ONNX remains disabled and unqualified. [Closure gates](../qa-internal/RELEASE_BLOCKERS.md)
