# Known limitations

- AI Advisor is rule-based. Persistent tonal evidence remains origin unknown by default. Noise, SNR and vocal attribution require appropriate input and method.
- Native PCM accumulation, spectral windows and loudness histograms are bounded in memory; the original spectrum/cutoff and transient heuristics still use sampled windows.
- Pre-render transition supports adjacent locked tracks. Draft roster is separate from locked output, has no transition playback, and its entries must be reconciled before export. Notes are held in browser localStorage per album revision and setting tuple.
- Clean and fixed-target Radio Edition were tested with fixtures. Full editable Vintage chain integration and broad output profile verification remain.
- Local MCP retry IDs, job state and pending approval requests remain process-local. Persisted approval and JSONL survive restart; retention, complete event coverage and failure policy require work.
- Omni CTC and HT-Demucs real model paths are not verified. Local installation was verified on the existing Node/FFmpeg setup; clean install on a fresh machine is pending.
