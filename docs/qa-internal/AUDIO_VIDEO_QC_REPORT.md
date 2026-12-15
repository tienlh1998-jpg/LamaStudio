# Audio and video QC

| Asset | Duration | 1777 Hz Track 10 cue measured at | SHA-256 |
| --- | --- | --- | --- |
| album.wav | 665.000 s | 662.2 s | `6105000f2645ae76a82b3178bee8a1c554c18e8ec5c593fbd3a387f783f87375` |
| album.mp4 | 665.000 s | 662.2 s | `7bef71041ea20bfab613fc3c660778da5708283ca3e5537fcbc3fde044e8a020` |
| album-preview.mp4 | 5.000 s (album 660–665 s) | 2.2 s | `dd22999b2537fc088c5de266dcfc394672340ede963a85b7a02456d4646cb588` |

Artifacts and raw probe results are in `exports/rc-qa/full-album-retry/`. WAV is PCM s24le. MP4 audio/video both start at zero and have matching stream durations, H.264 1920×1080 plus AAC. Cue amplitude was ~0.15 across the three decodes, with pre-cue amplitude near 0.000016. Ten WAV input hashes were unchanged. Karaoke and shorts smoke outputs measured 1.000 s and 0.666667 s. These are synthetic technical checks. Artist listening and approval of real album decisions are separate.

Clean fixture preserves the deliberate 5 LU contrast. At −16 LUFS / −1.5 dBTP on the 10-second editable Radio fixture, output loudnorm measured −16.02 LUFS and −12.38 dBTP. The ebur128 check found −15.4 LUFS and −12.4 dBTP, outside the ±0.5 LU loudness tolerance. Both checks are retained in the report. Investigate meter/filter behavior on longer, representative program material before signing off.
