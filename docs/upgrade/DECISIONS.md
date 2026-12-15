# Decisions

- Keep native Node, the existing UI and filesystem-backed stores.
- Keep the standalone denoise and join output formats. Use float WAV between source effects, then export a 24-bit WAV at the source sample rate and layout.
- Standalone mastering retains the input rate and layout. Its conformance result uses an independently measured output with 0.5 LU tolerance and no measured true-peak overshoot.
- The spectrogram covers the first 60 seconds to bound the amount of data used by showspectrumpic. Analysis results carry the interval explicitly.
- Use local fixture audio. The Suno identifiers are metadata and no source media has been downloaded.
