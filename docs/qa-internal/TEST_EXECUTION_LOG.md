# Internal test execution

Windows, Node 24.21.0, FFmpeg/FFprobe 9.0.2 and Microsoft Edge. All mutating workflows use generated audio and an isolated data root.

| Case | Status | Reproduction and evidence |
| --- | --- | --- |
| TEST-LAMA-003 | PASS | `node --test tests/advisor.test.mjs`. Ten cases through backend. Job and report IDs in `exports/rc-qa/advisor-final.log`. |
| TEST-LAMA-004 | PASS | `node --test tests/rc-workflows.test.mjs`. Ordered effects, bypass, cancellation, immutable input. |
| TEST-LAMA-005 | PASS with release limitations | `node --test tests/mcp.test.mjs`. Real stdio and API, approval, permissions and audit after API restart. |
| TEST-LAMA-006 | PASS in fixture | Clean WAV frames and separate Radio output. |
| TEST-LAMA-007 | WARNING | Editable Radio high-pass rendered. The loudnorm remeasurement and ebur128 disagree on compliance for the 10-second tone fixture. |
| TEST-LAMA-008 | PASS in fixture | Intentional 5 LU contrast retained. |
| TEST-LAMA-009 | PASS in fixture | Ten-track 30-minute automated timeline in npm test. |
| TEST-LAMA-010 | PASS in fixture | Full WAV and MP4 plus late preview via Edge. Independent FFprobe/decode evidence in `exports/rc-qa/full-album-retry/acceptance.json`. |
| RC-TRANSITION-01 and RC-DRAFT-01 | PASS | `node tools/acceptance-rc-transition.mjs`. Gap, stereo/mono, A/B, scoped notes, draft guard and byte-identical download in Edge. |

Production album JSON SHA-256 before and after: `AEC33EDFB74974908DD600BE841F68A2F203F414BEE3394112E93CEFE03EC134`. Locked Track 04 WAV SHA-256: `04A26AE09FD97D4C7CD17B7F4710EAEC0D7A34246286B4195EF3771BC326592A`.
