# Root cause analysis

- Advisor previously equated candidates and default steps. The v2 contract keeps defaultEffectChain empty and makes the rendered trial a separate explicit interaction.
- Clipping was measured after conversion to stereo then averaging to mono. The new streamed native PCM pass measures each channel before any fold-down, and also measures whole-file stereo, DC, spectral balance and mono level change.
- HTTP adoption checked the version existed. It now checks the approved ID and optional expected revision under the source serialization lock.
- Prior audit was console-only. The backend appends local JSONL; version metadata includes source and output SHA-256 and job ID. Audit failures surface in stderr; failure recovery and full scope remain open.
- Source list/take fetches were async with unconditional render on response. A delayed source list response could overwrite the already-selected take page. Page/asset guards discard stale responses.
- The album previously needed a rendered output to audition a transition. The pre-render job returns existing locked head/tail PCM and Web Audio plays the two windows. This does not mutate the album.
