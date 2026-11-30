# maze

Competitive 3D maze game for the NitroXR ecosystem. Live at
https://nitroxr-games.github.io/maze/ — logic runs locally, 3D assets and
leaderboards stream from the NitroXR Cloud.

## Run locally

Requires Node 20+ and Python 3 (macOS ships both).

```bash
npm install
npm run dev      # builds maze.js and serves http://localhost:8080
```

Controls: WASD/arrows move · E/Space interact · T level editor · V camera ·
N daily challenge · H hide UI · R restart (from the end screen).

The run ends when you reach the portal on all three levels — or when the
sentinels have caught you three times. A completed run is ranked by elapsed
time (fewest seconds wins); a run you lost is not submitted to the board.

## Scripts

- `npm test` — headless smoke test (game logic + live cloud wiring)
- `npm run check` — syntax-check all sources
- `npm run build` — browser bundle (`maze.js`, gitignored)
- `node tools/perf/measure.mjs` — scene-graph / triangle / CPU-cost baseline and per-camera frustum visibility (no GPU required; see `tools/perf/README.md`)
