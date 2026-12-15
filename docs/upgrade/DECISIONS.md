# Decisions

- Keep the native Node server, existing UI, SourceStore, ProjectStore and source media. Standalone mastering keeps source sample rate and layout. Quick join and standalone denoise keep their compatibility format.
- Use a shared audio format policy, Float32 intermediates and explicit output formats. Source rendering retains at most the previous and current intermediate while processing consecutive effects. WAV output reserves room for RF64 only if needed.
- Run sampled spectrum and spectrogram separately from full-file statistics. Use a bounded interval for image rendering and record source-coordinate coverage, measurement provenance and heuristic limits.
- With MCP, keep process scheduling and filesystem writes in the existing HTTP app. Restrict the stdio bridge to localhost and explicit UUID scopes. Keep approval under the source workspace’s existing persistent revision mechanism.
- Keep album audio portable at an explicit 48 kHz stereo policy with locked file copies. Compute transitions from sample counts. A Clean pass feeds the derived Radio Edition. Reports include output QC and chapter positions.
- Keep the advisor conservative and local. Agent input goes through the registry. Model weights and user audio are not downloaded.
