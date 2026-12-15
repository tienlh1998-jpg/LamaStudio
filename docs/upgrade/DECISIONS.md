# Decisions

- Keep the native Node server, existing UI, SourceStore, ProjectStore and source media. Standalone mastering keeps source sample rate and layout. Quick join and standalone denoise keep their compatibility format.
- Use a shared audio format policy, Float32 intermediates and explicit output formats. Source rendering retains at most the previous and current intermediate while processing consecutive effects. WAV output reserves room for RF64 only if needed.
- Run sampled spectrum and spectrogram separately from full-file statistics. Use a bounded interval for image rendering and record source-coordinate coverage, measurement provenance and heuristic limits.
- With MCP, keep process scheduling and filesystem writes in the existing HTTP app. Restrict the stdio bridge to localhost and explicit UUID scopes. Keep approval under the source workspace’s existing persistent revision mechanism.
- Keep album audio portable at an explicit 48 kHz stereo policy with locked file copies. Compute transitions from sample counts. A Clean pass feeds the derived Radio Edition. Reports include output QC and chapter positions.
- Keep the advisor conservative and local. Agent input goes through the registry. Model weights and user audio are not downloaded.

## Precision tonal restoration

Keep ordinary parametricEq at Q ≤20. precisionTonalRepair isolates narrow cuts in an advanced schema (80–8,000 Hz, Q 21–200, −6–0 dB, Float64 internal coefficients). Q=200 is the verified upper target, not a claim that ring tails are inaudible. The conservative gain range limits deep cuts and the render checks Nyquist and stable poles. The region engine retains full wet context then uses existing 10 ms dry/wet boundaries.

## v0.4 internal QA checkpoint

Conservative defaults preserve source and never schedule a trial. Draft decisions do not change locked track state. Radio settings require an explicit selection. A dual-meter disagreement remains visible as a QC issue.
