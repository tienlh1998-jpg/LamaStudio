# Release blockers

**INTERNAL RELEASE CANDIDATE BLOCKED.**

1. Complete coverage and recovery of audit/job lifecycle. Current JSONL persists key events, but request IDs and job results are process-local, and incomplete/failed audit writes have no durable reconciliation.
2. Finish the Album Intelligence workflow: pre-render comparison for draft sources, integrated cross-track profile, persisted notes and clear validity after edits.
3. Complete the mastering approval/QC matrix and individual processed exports. Editable Radio renders via the saved EQ/dynamics chain. For the 10-second high-pass fixture, loudnorm measured −16.02 LUFS and the separate ebur128 pass measured −15.4 LUFS against −16 ±0.5 LUFS. Investigate on representative full-length material before passing the QC gate.
4. Complete systematic UI/accessibility/legacy end-to-end testing, resume/recovery, clean install and capacity/cancellation matrix. Model-driven legacy claims require model weights and licensed fixture use.
5. Resolve or formally accept the residual ONNX installer advisories after testing the compatible candidate with actual models.

Artistic acceptance remains separately gated by the user. WAV Track 03 is missing in the existing production inventory; do not substitute decoded Opus as a lossless source. Production album is protected from release testing.

