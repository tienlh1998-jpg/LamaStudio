# Release blockers

**INTERNAL RELEASE CANDIDATE BLOCKED.**

## Core capability

| Gate | Status | Cause, evidence and impact |
| --- | --- | --- |
| Multi-file durability and audit | BLOCKER | Primary metadata rename is the commit point for projects, sources and albums. Tests inject failed primary publication and failed backup publication. Deletion skips physical source cleanup while the backup is stale. A recovery copy and the committed media can still reside on the same volume. The JSONL audit, job lifecycle, MCP request/scope records and version/asset commit also live in separate files. Existing terminal/scope/audit fault cases fail closed, and Windows rejects another server for the same data root. Simultaneous loss of the primary and recovery paths, directory metadata loss after power interruption, and a cross-record storage failure during adopt or lock have no qualified transactional recovery. Impact is limited to workspaces with such faults. This gate requires a durable transaction/backup policy and validation against the agreed storage failure model. |
| Album intelligence and approval | WARNING / PARTIAL | Integrated locked/draft transitions accept source take or version, use exact asset IDs, and expose current and historical notes. The HTTP quality profile is checked against a full-file measurement. Audition simulates fades/gap/crossfade and matched relative levels. It does not simulate per-track target processing and the output limiter. Radio has explicit audio-final approval. Clean and video do not yet provide an equivalent final-artifact approval record where that gate is required. |
| Technical QC and capacity | BLOCKER | A 30:50 ten-track browser export produced full WAV and 1080p MP4 plus a late MP4 preview. End cue, stream clocks, frames and hashes pass. The pressure preflight and album cancellation are fixture-tested. The evidence does not yet cover disk exhaustion during an active write, realistic multi-job pressure or repeated cancellation under resource limits. |
| UI and legacy regression | WARNING / PARTIAL | Sources, draft and locked album, historical notes, Radio approval, real karaoke export before/after restart, and default capability gating were exercised. Edge verified Escape returning focus for a transition dialog. The full keyboard/screen-reader matrix, subtitle/settings and every legacy editor journey are still unqualified. |
| Advisor and DSP assurance | WARNING / PARTIAL | Twelve analysis cases and the actual MCP tonal trial route cover evidence, contract, validation, safety, preview/A/B, version/delta and approval/export. Conservative default stays empty. Localized short upper-band burst evidence and a broader transient/rate matrix remain unqualified. Declipping is not advertised. |

## Optional capability

ONNX runtime, stem separation, vocal-stem QC and automatic lyric alignment are off the default install and startup path. Edge checked disabled, missing-model and available-but-unverified UI states. Manual lyric timing, karaoke rendering, DSP, Album Studio, mastering and export remain core and must pass regardless. A fresh default dependency audit found zero advisories; optional ONNX and its installer have a separate lockfile and remain NOT VERIFIED. Genuine model weights and an approved compatible installer are required to qualify the optional distribution. Missing models do not waive any default gate.

Production artistic acceptance is separate from this software and technical QC verdict. Track 03 has no verified lossless source for the selected take. Track 04 and the production album are read-only for QA. See [handoff](INDEPENDENT_QA_HANDOFF.md) for reproduction and checksum evidence.
