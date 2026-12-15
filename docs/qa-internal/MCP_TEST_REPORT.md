# MCP test report

Real Node SDK stdio to local application, authorized token and scoped records. tests/mcp.test.mjs verifies discovery, scope, forged revisions, idempotent dispatch and mismatched request parameters, cancellation, render, unapproved HTTP adoption, approval, WAV/FLAC/preview paths and guardWorkspacePath. Backend and stdio restart are exercised while retaining the same isolated SourceStore. Manual approval and earlier audit records persist.

Audit location: data/audit/operations.jsonl. Audit records only exist for the operations wired to append. Job state, fresh pending approval requests and request IDs remain process-local. Exact caller identity is local-ui or local-mcp channel attribution. There is no remote MCP.
