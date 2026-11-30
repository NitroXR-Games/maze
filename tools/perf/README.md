# Performance harness

There is no GPU in the CI/dev environment — no `/dev/dri`, and headless
Chromium cannot create a WebGL context — so this harness measures the parts of
frame cost that do not need one:

- the size of the scene graph (draw calls, meshes, entities) for a real maze;
- the **triangles** those meshes add up to, read from the actual GLBs on the
  CDN;
- the game's own per-frame CPU work (collision, sentinel AI);
- how many walls each desktop camera mode actually puts in the frustum.

It uses the real `MazeEngine`, `Player`, `Sentinel` and `CameraRig` classes;
only the renderer is stubbed.

```bash
node tools/perf/measure.mjs                 # all levels, human-readable
node tools/perf/measure.mjs --level 3       # one level
node tools/perf/measure.mjs --json          # machine-readable
node tools/perf/measure.mjs --frames 1000   # more CPU samples
node tools/perf/measure.mjs --seed 7        # another maze
```

## What it cannot tell you

The harness cannot measure GPU time, fill rate, or real frame rate. The
triangle column is a **cost model**, not a measurement. Treat it as a budget
check: it tells you the scene is 2.8M–4.6M triangles per frame before the GPU
sees it, which is far outside what a mobile XR GPU sustains at 72–90 Hz.

**XR renders once per eye, so double the triangle column for a stereo frame.**

## Baseline (seed 42, 400 frames)

| level | walls | draw calls | triangles/frame | scene meshes | gen ms | logic ms/frame |
|------:|------:|-----------:|----------------:|-------------:|-------:|---------------:|
| 1 | 95 | 97 | 2,779,826 | 97 | ~1.6 | ~0.004 |
| 2 | 125 | 129 | 3,637,976 | 129 | ~0.7 | ~0.003 |
| 3 | 159 | 162 | 4,610,546 | 162 | ~0.8 | ~0.004 |

Every wall is one instance of `maze_wall_concrete.glb`: **1 draw call,
28,605 triangles**. The player avatar is 44,475 and the goal portal 17,876.
The game's own per-frame logic is negligible — collision and sentinel AI are
together under 0.01 ms. **The cost is triangles, not JavaScript.**

## Frustum visibility

Three.js culls per mesh, so the worst case above is not what every camera
draws. Measured with a real `THREE.Frustum` at the player's spawn cell:

| level | chase | first-person | top-down | orbit |
|------:|------:|-------------:|---------:|------:|
| 1 | 92 % | 4 % | 100 % | 100 % |
| 2 | 89 % | 3 % | 100 % | 100 % |
| 3 | 87 % | 3 % | 100 % | 100 % |

First-person sees a corridor's worth of walls (~114k triangles, ~228k in
stereo) — the XR pose is cheap. Chase, top-down and orbit sit above the
walls and look over the open-topped maze, which is why they see almost all of
it. **The triangle budget problem is a desktop-camera problem, not an XR
problem.**

## Why the wall asset is the lever

The wall, floor, goal, avatar and ghost GLBs all ship `POSITION` +
`TEXCOORD_0` and **no `NORMAL`** (fixed in runtime `0.3.4`, which computes
them at load). They are also generated at a density the use-case does not
need: a 1 m wall plate at 28,605 triangles.

Load-time decimation was evaluated offline (software rasteriser, then
meshoptimizer error-bounded simplification) and **rejected**: at 8,000 / 4,000
/ 2,000 / 1,200 triangles the chunky-concrete silhouette visibly smears, and
error-bounded variants that keep the shape (error `3e-3` → 4,519 triangles;
with normals + UVs weighted → 9,330) still distort the surface texture.

The mesh is irregular (17,768 unique U / 17,788 unique V values; only 3,420 of
28,605 triangles land on a UV grid), so it cannot be resampled onto a coarser
grid, either.

The correct fix is a purpose-built lighter wall (or a re-export with the
planar side faces reduced), which needs the art/R2 upload path. The Worker has
`POST /assets` for registry metadata only — binaries are uploaded to R2 out of
band — so this cannot be done from the client repo alone.
