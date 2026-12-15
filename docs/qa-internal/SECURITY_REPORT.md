# Security report

Local bind, MCP scoped token, revision validation and non-execution of arbitrary filtergraphs remain in place. Guard checks reject traversal and directory junctions. HTTP adopt and AlbumStore lock enforce approval. Source copies are verified on isolated data. Do not expose local API over a reverse proxy.

npm audit evidence is in ../../exports/rc-qa/npm-audit.json. The pre-existing ONNX installer tree still reports adm-zip and onnxruntime-node findings. The installed archive reader is used by the installer path. No force update was run; full remediation needs dependency verification with actual model workflows. [Destination links advisory](https://github.com/advisories/GHSA-vwc7-r8mq-g2x9) · [Allocation advisory](https://github.com/advisories/GHSA-7q85-xj36-vmfc)

Remaining verification includes broader upload/export path review, recovery under interrupted writes, and audit failure/retention review. No security release gate is claimed.
