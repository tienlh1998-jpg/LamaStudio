# Regression report

Run `npm run check`, `npm test`, `node tools/acceptance-rc-transition.mjs` and `node tools/acceptance-album-ui.mjs exports/rc-qa/independent-album`. Retained automated evidence is in `exports/rc-qa/regression-checkpoint.log` and `exports/rc-qa/browser-transition-final.log`.

The automated tests cover source recovery, path/symlink defenses, project packages and media cleanup, long audio and mastering, effects and region isolation, Album Studio timeline and exports, and MCP across restart. Edge exercised draft source selection through the render guard, locked transition playback, batch restoration, full and late-region album renders, karaoke and a short. Keyboard and screen-reader coverage, complete legacy UI journeys, actual-model separation/alignment and repeated clean-machine install remain open.
