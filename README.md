# glacier-futures

A glacier's projected ice to 2100 in 3D, in the browser: a year slider, play, and a Low / Middle / High emissions switch (SSP1-2.6, SSP2-4.5, SSP5-8.5). The ice comes from the [OGGM](https://oggm.org) glacier model run with 13 CMIP6 climate models, spread onto a map with OGGM's `distribute_2d`, and baked into small static files. The viewer is one HTML page and one module: no server code, no build step.

This project does no glacier modelling of its own. OGGM does that. What it adds is the path from OGGM's runs to an interactive page anyone can open, with the citations built in, and a check that the result matches OGGM's published projection for the same glacier.

## Mendenhall Glacier, checked against OGGM's published projection

The included example is Mendenhall Glacier, Alaska (RGI60-01.00709). `pipeline/check.py` compares its whole-glacier volume with OGGM's published per-glacier runs for the same 13 models (OGGM standard projections v1.1, OGGM 1.6.3):

| Share of the 2020 ice left in 2100 | Published | This bake |
|---|---|---|
| Low (SSP1-2.6) | 34% (21–46) | 33% (21–46) |
| Middle (SSP2-4.5) | 20% (12–36) | 21% (12–35) |
| High (SSP5-8.5) | 12% (3–23) | 13% (3–24) |

Medians of the 13 models, ranges in brackets. 2040 and 2070 agree as closely; the largest median difference is 0.3 points.

## Make one for another glacier

Any glacier in RGI 6.0 that OGGM covers works. You need [uv](https://docs.astral.sh/uv/) and Node 20 or later.

```bash
uv run python -I pipeline/run.py RGI60-11.01450                     # OGGM runs: 13 models x 3 scenarios
uv run python -I pipeline/bake.py RGI60-11.01450 aletsch --region "Bernese Alps, Switzerland"
uv run python -I pipeline/check.py aletsch                         # exits 1 if it drifts from the published runs
npm run serve                                                       # http://127.0.0.1:8417/?g=aletsch
```

- `run.py` downloads OGGM's prepared glacier directory, cuts each climate model's monthly temperature and precipitation at the glacier out of OGGM's hosted CMIP6 files (byte ranges, about 100 KB per file instead of 600 MB), bias-corrects them to W5E5 over 2000–2019, runs OGGM from its historical dynamic spinup to 2100, and distributes each run onto the map. About 30 seconds per run on a laptop; downloads and runs go to `data/` (ignored by git).
- `bake.py` writes `web/glaciers/<slug>/` and adds the glacier to `web/glaciers/index.json`. Mendenhall's bundle is 1.9 MB.
- `check.py` reads only the volume variable of OGGM's published runs over HTTP.

The settings follow OGGM's standard projections. One matters more than it looks: OGGM's `process_cmip_data` bias-corrects over 1961–1990 unless told otherwise, and with that default Mendenhall kept about 9 points less ice in 2100 under the low scenario than the published runs.

## Bundle format

`web/glaciers/<slug>/`:

- `meta.json`: grid (`nx`, `ny`, `dxM`, origin, proj4), `years`, keyframe `step`, `iceMaxM`, scenarios with the whole glacier's volume left per year (median, min, max over the models), the model list, OGGM version, bias-correction period, credits.
- `bed.i16`: Int16 metres, row 0 north. The terrain in OGGM's glacier directory (Copernicus GLO-90 for Mendenhall; OGGM picks the source per region) minus OGGM's inverted ice thickness. Fixed over time.
- `ice.u8`: Uint8 `[scenario][keyframe][row][col]`, thickness = (v / 255)² × `iceMaxM`. Per cell, the median over the models of the distributed thickness. The viewer interpolates between keyframes.

URL parameters: `?g=<slug>&s=<ssp126|ssp245|ssp585>&y=<year>&x=<height exaggeration>`. `window.glacierFutures` exposes `setYear` and `setScenario` for scripted captures.

## What it is and is not

- A projection, not an observation, and labelled as one on the page.
- OGGM models a glacier along elevation-band flowlines; `distribute_2d` spreads that back onto the map by elevation and distance from the terminus. The map is a plausible picture of where the ice goes, not a 2D ice-flow simulation. For that, see IGM below.
- The ice drawn per cell is the median over the models, cell by cell. It is not any single model's run.
- The bed does not change, and lakes that open as the ice retreats are not drawn.
- Resolution is OGGM's map grid: 156 m for Mendenhall, coarser for large glaciers.

## Credits and what to cite

If you use the output, cite what it is built on (the page lists these too):

- OGGM: Maussion et al. 2019, *Geoscientific Model Development* 12, 909–931, [doi:10.5194/gmd-12-909-2019](https://doi.org/10.5194/gmd-12-909-2019), and the OGGM version.
- OGGM standard projections v1.1 (Schuster, Schmitt, Vlug & Maussion 2026), whose setup this follows and which `check.py` compares against: [doi:10.5281/zenodo.8286064](https://doi.org/10.5281/zenodo.8286064) (the record for all versions; the v1.1 DOI given in OGGM's README, zenodo.8286066, did not resolve on 2026-12-10).
- CMIP6: Eyring et al. 2016, [doi:10.5194/gmd-9-1937-2016](https://doi.org/10.5194/gmd-9-1937-2016).
- W5E5 v2.0: Lange et al. 2021, [doi:10.48364/ISIMIP.342217](https://doi.org/10.48364/ISIMIP.342217).
- Randolph Glacier Inventory 6.0: RGI Consortium 2017, [doi:10.7265/N5-RGI-60](https://doi.org/10.7265/N5-RGI-60).
- Global CMIP6 glacier projections with OGGM and other models: Zekollari et al. 2024, *The Cryosphere* 18, 5045–5066, [doi:10.5194/tc-18-5045-2024](https://doi.org/10.5194/tc-18-5045-2024).
- Terrain, where it is Copernicus DEM GLO-90 (as for Mendenhall): produced using Copernicus WorldDEM-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA.

## Related open-source projects

- [OGGM](https://github.com/OGGM/oggm) (BSD-3-Clause): the glacier model all of this runs on.
- [oggm-3dviz](https://github.com/OGGM/oggm-3dviz) and [glacier3dviz](https://github.com/OGGM/glacier3dviz) (BSD-3-Clause): OGGM's own 3D visualisation in Python (PyVista), for images and videos from notebooks. glacier-futures is the browser counterpart: interactive, no Python needed to view.
- [OGGM-Edu](https://github.com/OGGM/oggm-edu) (BSD-3-Clause): teaching material and interactive glacier apps.
- [OGGM standard projections](https://github.com/OGGM/oggm-standard-projections-csv-files): the published per-glacier runs `check.py` compares against.
- [PyGEM](https://github.com/PyGEM-Community/PyGEM) (MIT): another global glacier evolution model.
- [IGM, the Instructed Glacier Model](https://github.com/instructed-glacier-model/igm) (GPL-3.0): 3D ice flow on the GPU, for glacier change in full 2D.
- [GlacierDashboard](https://github.com/FAU-glacier-systems/GlacierDashboard) (FAU): an interactive 3D dashboard of Alpine glaciers to 2100, served by Python (Dash).

## Licence

Code: MIT (see `LICENSE`). The baked data in `web/glaciers/` derives from the sources above and carries their terms and citation requests.
