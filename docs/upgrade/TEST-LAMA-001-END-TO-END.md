# TEST-LAMA-001 — End-to-end replay

| Gate | Status | Evidence |
| --- | --- | --- |
| DSP Proof of Concept | PASS | Existing external FFmpeg CLI output retained as baseline. |
| Effect Registry | PASS | Separate precisionTonalRepair accepted Q=200. Parametric EQ max Q=20 is unchanged. |
| Backend render | PASS | HTTP job `46befaa1-5e96-4699-94fb-32d25314e784`, version `b33f6f49-800f-4909-9faf-34f1f9d139f2`. |
| MCP execution | PASS | Real stdio client and service. Render job `957300c2-62f9-4bca-8fa2-f97299f9f42c`, version `b7b2e138-9d02-43dc-a2f8-9ddb46eda795`. |
| Restoration Advisor | PASS | The rule-based service returned evidence, alternative explanations and a conservative Q=100 / −2 dB proposal. The explicit Q=200 / −3 dB chain was a separate replay of the prior experiment. |
| Human artistic acceptance | PASS | On 2026-12-15 the user listened to A/B and approved MCP version `b7b2e138-9d02-43dc-a2f8-9ddb46eda795`. Approval is persisted in the isolated SourceStore. No adoption or album insertion. |

## Evidence

The replay used a copied take with SHA-256 `adc8d33ef15ac785e1832ace39558ce81a1d8233745a25aff00eb356c1906d2d`. The source and imported copy matched that hash after processing. The source ID was `6371de37-9a7d-489e-b234-5622516ef3e3`, take ID `458e90b3-e781-4094-b05c-5cb673080ef8`. Full request IDs, revisions, arguments, responses, approval evidence and job IDs are recorded in `exports/dem-ba-muoi-v61-review/replay-verified/execution.json` on this workstation. The corresponding tools include analyze_audio, get_audio_report, create_processing_plan, validate_effect_chain, analyze_filter_safety, render_preview, render_version, compare_versions, generate_difference_signal and request_version_approval.

Analysis job `abf43cd8-c5bb-4f10-99dc-8dc3b3b49d2e` measured 248 seconds in complete two-second windows and reported the remaining 1.56 seconds as an incomplete tail. The detector found 850.002 Hz at 84.68% persistence and 899.999 Hz at 90.32%. The earlier offline analysis used a different channel aggregation and acceptance rule. Neither result identifies the signal as noise. The report preserves prominence, stability, left/right estimates, time ranges and methodology.

Both render paths produced identical decoded PCM, 11,978,880 frames at 48 kHz stereo PCM24, 249.560 s. Comparing with the prior PoC gives at most one PCM24 LSB of error and −153.23 dBFS RMS difference, consistent with intermediate Float32 rounding between application steps. Independent FFmpeg measurement gives −15.77 LUFS, −4.36 dBTP and 2.9 LU LRA. The application's quick ebur128 report used coarser rounding of −15.7 LUFS and −4.4 dBTP. At 12, 80 and 220 seconds, the two bands attenuated by 2.91–3.29 dB.

Preview job `5cdb787c-8390-4e2c-a2e9-ad414562d09c` produced original and processed clips for 74–88 seconds. The downloadable review copies were gain matched after export to −15.95 LUFS each. Delta job `dff7ff48-607c-4904-b01b-cf68f6e808b6` reported lag 0 and exported Float32. Independent sample-by-sample verification matched source minus MCP-rendered PCM. The Delta is a difference signal, including phase and musical changes.

## Limits and repeatability

The analyzer's spectral estimates cover 20–1,900 Hz after resampling for analysis. Precision safety uses a coefficient model rather than an audible quality grade. The region path computes the wet signal in context, then fades it against unprocessed audio at the boundary. A cropped preview has less state context than a full render. The standalone PoC impulse test remains the measured FFmpeg reference for these two filters.

Run `node tools/replay-tonal-restoration.mjs <source-wav> <new-output-directory> <expected-sha256>` from the repository. The tool keeps a separate workspace and emits an execution ledger. Review output files in the existing playback page or in the isolated workspace. No album actions are required.

Full regression suite passed 48/48. The two leveled preview copies each contain 672,000 frames per channel and align at lag 0 with the 74–88 second source interval.

The acceptance receipt is stored in `exports/dem-ba-muoi-v61-review/replay-verified/artistic-acceptance.json`. Source WAV and PoC hashes were verified before and after recording approval.

## Album inclusion after artistic approval

The user subsequently authorized locking the approved MCP version as Track 04 in Minh Âm Radio Vol.01 – Tết Hồi Đó. LamaStudio created the album record in the default local data store and retained the exact version ID and SHA-256. Only Track 04 is currently locked. No album mastering or export was started. The lock receipt is `exports/dem-ba-muoi-v61-review/replay-verified/album-track-04-lock.json`.
