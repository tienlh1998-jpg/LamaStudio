# Architecture

The native HTTP server dispatches background jobs to Node application modules. FFmpeg receives argument arrays. SourceStore maintains takes, reports and immutable derived version files with revision backups. ProjectStore and browser state feed the shared scene renderer for preview and export.

The mastering job measures its input, renders to a sibling temporary file and independently measures the encoded output before publishing it with a no-replace hard link. The analysis module reports time coverage for full-file statistics, sampled DSP and the spectrogram. Source effects pass float WAV intermediates to the existing final WAV export.
