# Architecture

The native HTTP server dispatches bounded jobs to Node application modules. FFmpeg receives argument arrays. SourceStore maintains takes, full reports and immutable derived versions. ProjectStore and browser state feed the shared scene renderer for karaoke and video export.

The audio format module defines policy for self-contained inputs and four audio encodings. SourceStore and the renderer share the effect registry with HTTP and MCP. Preview jobs crop a selected region, run the same processing pipeline, and return before/after measurements and two local playback URLs.

The MCP stdio child uses the official SDK. A fixed, authenticated endpoint on the running HTTP app validates scope and revisions before calling the same application services. AlbumStore maintains version locks and album revisions. Album rendering stages PCM tracks on disk, streams their transitions through FFmpeg and verifies the result against the sample-derived timeline.

## v0.4 internal QA checkpoint

PCM statistics stream at the decoded source sample rate. Advisor v2 separates evidence, decisions and optional trials. Album Studio previews adjacent locked tracks via clip jobs and browser WebAudio. Selected MCP and version lifecycle events persist to JSONL.
