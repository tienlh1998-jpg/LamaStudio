# Performance report

The Edge cue fixture used 10 tracks and 665 seconds. The acceptance script recorded 145.721 wall-clock seconds for its timed rendering stage on this host. The prior full automated pass completed in 79.1 seconds with concurrent tests. The disk-backed album test also completed a ten-track 30-minute timeline. See the acceptance JSON and automated logs for boundaries and individual test timings.

The PCM analyzer processes decoded frames in a streaming pass and bounds the spectral work to sampled FFT windows. Album render stages float PCM to disk and checks the duration and available workspace space. Peak RSS, multi-job throughput, sustained cancellation under pressure and low-disk recovery remain unmeasured. Treat these durations as observations from the fixture runs.
