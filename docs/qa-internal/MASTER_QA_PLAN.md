# Internal QA master plan

Scope follows frozen LamaStudio v0.4. Use only isolated synthetic QA stores for any writes, renders or approvals. Production album 563ab492-faff-4f6b-becb-98e5e84fd70b remains read-only. Its pre-audit album JSON SHA-256 is AEC33EDFB74974908DD600BE841F68A2F203F414BEE3394112E93CEFE03EC134 and approved Track 04 remains b7b2e138-9d02-43dc-a2f8-9ddb46eda795.

Audit baseline: branch upgrade/v0.4-audio-engineering, HEAD 2f5b72f, pre-existing album numbering changes in backend/album-studio.mjs and src/albums.js plus the two QA docs. Node 24.21.0, Windows, FFmpeg 9.0.2 on PATH, local Edge and stdio SDK. Installed direct deps: MCP SDK 1.32.2, FFmpeg Static 5.2.0, ONNX Runtime 1.23.2, Playwright Core 1.56.1 and Zod 4.6.7. No model weight folder present.

Separate software, technical QC and artistic gates. Read existing architecture, MCP contracts, foundation and TEST-LAMA-001 documentation, TEST-LAMA-002 exports and the Album Quality Intelligence capability report. Independent QA directory, QA FOLLOWUP, UPDATED CAPABILITY GAP REPORT, and previous TEST-LAMA-003–005 artifacts were not present in the scanned workspace. Verify findings from actual behavior independently.

Execution order: data preservation; advisor/full-file evidence; permissions and persistent audit; Album Studio; regression and artifacts; gate review.
