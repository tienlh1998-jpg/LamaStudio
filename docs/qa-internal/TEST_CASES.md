# Test cases

| ID | Input | Expected |
| --- | --- | --- |
| TEST-LAMA-003 | Ten synthetic WAVs staged in a temporary SourceStore | Analyze via HTTP service, retrieve report and run Advisor. Conservative default, correct clean/unknown/optional/manual branches, unchanged source and no versions. |
| TEST-LAMA-004 | Tone rendered with gain and limiter in both orders | Order affects output, disabled steps bypass, cancellation prevents publishing, original unchanged. Existing effect fixtures cover region and multiple format paths. |
| TEST-LAMA-005 | Isolated real stdio MCP session and HTTP companion | Schema/scope checks, analysis/approval/render, reject unapproved adopt, durable audit and approved state after restart. |
| TEST-LAMA-006 | Two synthetic PCM masters | Clean preserves relative loudness, produces expected frames and remains intact. |
| TEST-LAMA-007 | Same QA inputs, separate Radio Edition | Decode FLAC and independently verify −16 LUFS ±0.5 and peak ≤−1.5 dBTP. Run an explicit high-pass chain. Report both the loudnorm and ebur128 results and retain a warning when either misses the gate. |
| TEST-LAMA-008 | Two sources 5 dB apart | Clean track reports retain 5 LU of intentional contrast. |
| TEST-LAMA-009 | Ten generated tracks >30 minutes | Sample-count based chapters and duration/disk-backed rendering. |
| TEST-LAMA-010 | Browser 10-source cue album | Import, approval, locks, full WAV and full/late-region MP4, cue position and codec/stream duration checks. Karaoke and short regression. |
| RC-TRANSITION-01 | Two isolated locked sine sources | Open preview before any album render, play, toggle stereo/mono and A/B, note retrieval per settings and unchanged album revision. |
| RC-DRAFT-01 | Synthetic take and empty album | Accept unapproved take in draft only, reject stale revisions and prevent draft rendering. |

