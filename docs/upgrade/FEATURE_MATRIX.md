# Feature matrix

| Classification | Capability | Status |
| --- | --- | --- |
| EXISTING | Project/source recovery, cleanup, karaoke, shorts | PASS on regression or smoke fixtures |
| EXISTING | Omni CTC, HT-Demucs | NOT VERIFIED, model weights absent |
| REFACTOR | Audio format policy, FFmpeg discovery, full-file/reference analysis | PASS |
| EXTEND | Region analysis, metric provenance and spectrogram limits | PASS |
| EXTEND | Professional effect registry, restoration and chain UI | PASS on registered parameters and fixture tests |
| EXTEND | A/B and region processing | PASS for crop preview, synchronized position and tapered effect regions |
| NEW | Rule-based and external AI coordination | PASS for rule-based/manual/agent workflows, DEFERRED for built-in LLM provider |
| NEW | Local stdio MCP | PASS with opted-in scopes and manual approval |
| EXTEND | Restoration preset batch | Sequential version jobs, per-source revision checks and separate approval |
| NEW | Album Studio | PASS for locked tracks, audio, chapters, QC and 1080p fixture |
| DEFERRED | Model-specific and artistic acceptance | BLOCKER pending source WAVs or model validation |
| DEFERRED | Python, VST3, remote transport, 4K | DEFERRED |

## Precision tonal restoration

Precision restoration has a separate validated high-Q effect, bounded tonal scan and a source-minus-version monitor. TEST-LAMA-001 passes the backend and stdio renders. Artistic approval is pending.

## v0.4 internal QA checkpoint

Verified through fixtures: Advisor decisions, native signal stats, transition for locked tracks, draft roster render guard, isolated Radio chain, WAV and MP4 exports. Partial: jobs after restart, cross-track profile, mastering QC, legacy model and accessibility coverage.

## Current scope boundary

| Scope | Capabilities | Qualification |
| --- | --- | --- |
| Core | Project/source/version integrity, timing and karaoke render, DSP and Advisor, Effect Chain, local MCP, Album Studio and QA exports | Fixture pass for covered cases. Remaining fault, approval, accessibility and capacity gates are listed in the current blocker register. |
| Optional, off by default | ONNX, stem separation, vocal-stem QC and automatic alignment | NOT VERIFIED on real models. Separate installer and capability state. Manual timing and normal video export work without ONNX. |
| Production workflow | Real audio and artistic review | Existing Track 04 approval preserved. Technical fixture evidence does not confer approval on other real assets. |

## Final v0.4 qualification

| Scope | Qualification |
| --- | --- |
| Core reliability | JSON write-ahead journal, recovery before startup, checksummed outcome receipts, revision gates and safe staged-asset cleanup pass fault tests. |
| Core release delivery | Clean/Radio audio and full MP4 use independent QC, separate approval, and SHA-256-bound final downloads. |
| Core browser and legacy | Windows default browser suite, keyboard subtitle/settings, project-package and karaoke restart checks pass. |
| Optional models | ONNX and model-specific tools remain disabled by default and NOT VERIFIED on real models. |
