# glacier-futures — Development Guidance

Open-source browser viewer for OGGM glacier projections: a glacier's ice to 2100 in 3D with a year slider, play and Low / Middle / High scenarios. Split out of icemelt (`../icemelt`, private) on 2026-12-10 at Andy's request: "lets make an open source project that references the rest and does this". `AGENTS.md` and `CLAUDE.md` stay byte-identical. Private on GitHub at andyed/glacier-futures until Andy reviews it (2026-12-10); making it public is his call.

## Shape
- `pipeline/` (Python, uv): `run.py` OGGM runs for an RGI id, `cmip6_point.py` byte-range CMIP6 cuts, `bake.py` bundle for the viewer, `check.py` comparison with OGGM's published standard projections.
- `web/` (static): `index.html`, `viewer.js` (three.js from a CDN import map, no bundler), `viewer.css`, `glaciers/<slug>/` bundles.
- `npm test` checks bundles, credits and 8:1 contrast. `npm run serve` serves `web/` on port 8417.

## Rules
- **OGGM does the modelling.** This repo bakes and shows OGGM output; it does not tune or alter projections. A bake ships only if `pipeline/check.py` passes against the published runs.
- **Projection, labelled.** Every view and clip says it is a projection, names the scenario, the model count and the range.
- **Citations travel with the data.** Every DOI in `bake.py` must resolve (checked 2026-12-10).
- **8:1 contrast** on readable text (`tests/contrast.test.mjs`).
- Generated media (clips, renders) is made by a committed script into `output/` (gitignored), never committed.
