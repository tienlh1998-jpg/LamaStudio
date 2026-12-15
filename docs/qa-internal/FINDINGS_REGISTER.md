# Findings register

| Finding | Severity | Status | Evidence |
| --- | --- | --- | --- |
| Tonal component became the default Advisor chain | Release blocker | FIXED | TEST-LAMA-003 harmonic and stable-tone control. |
| Mono downmix hid clipped source samples | High | FIXED | Hard-clip fixture and native per-channel rail-count regression. |
| HTTP adoption could accept an unapproved version | High | FIXED | Real server negative test and serialized approval recheck. |
| MCP operation logs disappeared on process exit | High | PARTIAL | Durable JSONL and restart test. Job map, complete audit attribution and failed-write gating remain. |
| No pre-render transition in Album Studio | Release blocker | FIXED for locked adjacent versions | Edge RC-TRANSITION-01 and real API integration. |
| Source navigation could replace a newly opened panel with a delayed old response | High | FIXED | Reproduced by 10-track browser run; added active-view guards. |
| ONNX installer archive dependency advisories | High/moderate | OPEN | npm audit JSON, no safe model compatibility verification yet. |
