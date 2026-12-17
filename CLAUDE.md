# glacier-futures — Development Guidance

Open-source browser viewer for OGGM glacier projections: a glacier's ice to 2100 in 3D with a year slider, play and Low / Middle / High scenarios. Split out of icemelt (`../icemelt`, private) on 2026-12-10 at Andy's request: "lets make an open source project that references the rest and does this". `AGENTS.md` and `CLAUDE.md` stay byte-identical. Public on GitHub at andyed/glacier-futures (seen 2026-12-17); GitHub Pages is off.

## Shape
- `pipeline/` (Python, uv): `run.py` OGGM runs for an RGI id, `cmip6_point.py` byte-range CMIP6 cuts, `bake.py` bundle for the viewer, `detail.py` the finer drawing grid (Copernicus GLO-30 terrain, Farinotti 2019 thickness; rerun after every bake), `check.py` comparison with OGGM's published standard projections. `heightfields.py` writes each raster file's muriel.heightfield/2 header into `meta.json` / `detail.json` (bake and detail call it; run it alone to backfill and verify); muriel is pinned by commit in `pyproject.toml`.
- `web/` (static): `index.html`, `viewer.js` (page, controls, Sources sheet), `scene.js` (the lit 3D block: per-vertex shadows baked on load, OGGM's share left applied on the GPU; ported from icemelt's reel renderer 2026-12-11), `viewer.css`, `two-futures.*` (Low and High side by side, the README's loop), `glaciers/<slug>/` bundles. three.js and muriel's `geo_heightfield.mjs` (which decodes every bundle raster from its header) from a CDN import map, no bundler; the import maps and `pyproject.toml` pin the same muriel commit (`tests/muriel-pin.test.mjs`).
- `scripts/capture.mjs` (`npm run gif -- <slug>`) renders `two-futures.html` with installed Chrome (playwright-core) and ffmpeg.
- `detail.py` has been run on Windows (2026-12-11, `uv sync` installs there); `run.py` (OGGM) only on macOS.
- `npm test` checks bundles, credits and 8:1 contrast. `npm run serve` serves `web/` on port 8417.

## Rules
- **OGGM does the modelling.** This repo bakes and shows OGGM output; it does not tune or alter projections. A bake ships only if `pipeline/check.py` passes against the published runs.
- **Projection, labelled.** Every view and clip says it is a projection, names the scenario, the model count and the range.
- **Citations travel with the data.** Every DOI in `bake.py` and `detail.py` must resolve (checked 2026-12-10 and 2026-12-11). Sources show as a disclosure with one row per layer, never as a citation paragraph under the view.
- **8:1 contrast** on readable text (`tests/contrast.test.mjs`).
- Generated media (clips, renders) is made by a committed script into `output/` (gitignored), never committed. One exception, at Andy's request (2026-12-11): the README's loop, `docs/mendenhall-two-futures.gif`, made by `npm run gif`. Rerender it when Mendenhall is rebaked.
