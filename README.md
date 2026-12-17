# glacier-futures

**How much of a glacier you know will be left in 2100, and how much that depends on emissions.**

![Mendenhall Glacier in 3D from 2020 to 2100, low and high emissions side by side: 33% of its modelled 2020 ice is left under low emissions, 13% under high](docs/mendenhall-two-futures.gif)

glacier-futures draws the OGGM glacier model's projections in 3D in a web browser. Pick a glacier, drag the year from 2020 to 2100, and switch between low, middle and high emissions. The terrain is drawn at about 30 m, and the ice thins and pulls back where OGGM projects it will. Before a glacier ships, its whole-glacier volume is checked against OGGM's own published projection. The viewer is one static page: no server, no build step.

It is for anyone who would rather see a projection than read a table of one: a class, a newsroom, a visitor centre.

## Ten glaciers in 2100

Share of each glacier's modelled 2020 ice left in 2100: the median of 13 climate models, with the range across them in brackets.

| Glacier | Where | Low emissions (SSP1-2.6) | Middle (SSP2-4.5) | High (SSP5-8.5) |
|---|---|---|---|---|
| Athabasca | Columbia Icefield, Alberta | 43% (21–80) | 22% (10–62) | 2% (0–39) |
| Franz Josef | Southern Alps, New Zealand | 78% (40–97) | 36% (15–58) | 2% (0–19) |
| Great Aletsch | Bernese Alps, Switzerland | 35% (24–59) | 13% (8–38) | 0% (0–16) |
| Grinnell | Glacier National Park, Montana | 0% (0–34) | 0% (0–1) | 0% (0–0) |
| Longyearbreen | Longyearbyen, Svalbard | 14% (0–34) | 8% (0–21) | 0% (0–11) |
| Mendenhall | Juneau Icefield, Alaska | 33% (21–46) | 21% (12–35) | 13% (3–24) |
| Mer de Glace | Mont Blanc massif, France | 59% (38–78) | 27% (14–58) | 0% (0–22) |
| Pasterze | Hohe Tauern, Austria | 14% (5–49) | 2% (1–19) | 0% (0–1) |
| Perito Moreno | Southern Patagonian Ice Field, Argentina | 91% (78–107)* | 90% (68–99)* | 74% (52–88)* |
| Rhône | Urner Alps, Switzerland | 20% (11–37) | 6% (3–23) | 1% (0–8) |

\* Perito Moreno's front is set by calving into Lago Argentino, which the model leaves out. Its numbers are the surface-melt balance alone, not a forecast of where its front will be.

Every glacier's volume is within 2 points of OGGM's published projection at 2040, 2070 and 2100 in all three scenarios.

## What the model leaves out

OGGM is built to run every glacier on Earth with one setup, and this project uses that setup unchanged: the one behind OGGM's published global projections ([Zekollari et al. 2024](https://doi.org/10.5194/tc-18-5045-2024)). Running every glacier the same way means simplifying how each one melts and moves:

- **Melt comes from temperature alone.** A monthly temperature-index model turns air temperature and precipitation into melt and snowfall. It has no energy balance, and it does not tell fresh snow, old firn, bare ice and debris apart.
- **No calving.** Glaciers that end in a lake or the sea are run as if they ended on land. Mendenhall calves into Mendenhall Lake; Perito Moreno is shaped by calving.
- **Ice flows along one line.** OGGM moves ice down a single flowline of elevation bands, with the shallow-ice approximation. That suits long valley glaciers better than small cirque glaciers such as Grinnell.
- **The map is drawn afterwards.** OGGM's `distribute_2d` melts each elevation band onto the map, taking the thinnest ice in the band first, then smooths the result. It is a picture consistent with the modelled volume, not a 2D simulation of ice flow, and the map and the percentage can differ by a few points. The map cannot show a glacier growing past its outline.
- **The bed is estimated and fixed.** The rock under the ice is OGGM's estimate from surface slope and mass balance. Lakes that open as the ice leaves are not drawn.
- **2020 is modelled too.** Each run starts from the glacier's inventory outline and is spun up to the present: 1966 for Grinnell, 1978 for Franz Josef, 2000–2005 for the rest.
- **The ice on the map comes from two sources.** Its starting shape is the mapped thickness of Farinotti et al. 2019, a consensus of inversion models rather than a survey, on about 30 m terrain. How it thins comes from OGGM's map: each cell's median across the 13 models (not any one model's run) relative to 2020, on OGGM's coarser grid (156 m for Mendenhall). The finer grid sharpens the terrain and the ice's edge, not how the ice changes, and the percentages are OGGM's whole-glacier volume, not the volume drawn. The terrain (2011–2015) and the mapped ice can be years apart, so thin edges can disagree by metres. Only the chosen glacier's ice is drawn; neighbouring glaciers show as bare ground.

For a glacier in full 2D ice flow, see [IGM](https://github.com/instructed-glacier-model/igm).

## Add a glacier

Any glacier in the Randolph Glacier Inventory 6.0 that OGGM covers will run. The results are most trustworthy for land-terminating valley glaciers that are shrinking. You need [uv](https://docs.astral.sh/uv/) and Node 20 or later.

```bash
uv run python -I pipeline/run.py RGI60-11.01450                     # OGGM runs: 13 models x 3 scenarios
uv run python -I pipeline/bake.py RGI60-11.01450 aletsch --region "Bernese Alps, Switzerland"
uv run python -I pipeline/detail.py aletsch                        # the finer grid the viewer draws on
uv run python -I pipeline/check.py aletsch                         # exits 1 if the volume drifts from the published runs
npm run serve                                                       # http://127.0.0.1:8417/?g=aletsch
```

- `run.py` fetches OGGM's prepared glacier directory, cuts each climate model's monthly temperature and precipitation at the glacier from OGGM's hosted CMIP6 files (byte ranges, about 100 KB a file instead of 600 MB), bias-corrects them to W5E5 over 2000–2019, runs OGGM from its dynamic spinup to 2100, and distributes each run onto the map. About 30 seconds a run on a laptop. Downloads and runs go to `data/`, which git ignores.
- `bake.py` writes `web/glaciers/<slug>/` and adds the glacier to `web/glaciers/index.json`.
- `detail.py` adds a finer grid to draw on, over the same extent: Copernicus GLO-30 terrain, read from its cloud-optimised tiles on AWS (only the blocks under the glacier), and the consensus ice thickness of Farinotti et al. 2019 for the glacier, as OGGM hosts it. The grid is OGGM's divided by a whole number, so every OGGM node is one of its nodes: about 30 m, 50 m for the largest glaciers. It changes no modelled number. Rerun it after every bake; Mendenhall's bundle is 3.3 MB with it.
- `check.py` compares the whole-glacier volume with OGGM's published per-glacier runs, reading only their volume variable over HTTP. A glacier ships only if it passes. Kilimanjaro's Northern Ice Field did not (7.8 points apart in 2040), so it is not here.
- A glacier that needs a caveat of its own gets one line in `web/glaciers/notes.json`, shown on its page and its gallery card.
- `npm run gif -- aletsch` renders the two-futures loop above for a glacier into `docs/aletsch-two-futures.gif`. It drives installed Google Chrome and needs ffmpeg; run `npm ci` once first.

One setting matters more than it looks: OGGM's `process_cmip_data` bias-corrects over 1961–1990 unless told otherwise. With that default, Mendenhall kept about 9 points less ice in 2100 under low emissions than the published runs.

<details>
<summary>Bundle format and URL parameters</summary>

`web/glaciers/<slug>/`:

- `meta.json`: grid (`nx`, `ny`, `dxM`, origin, proj4), `years`, keyframe `step`, `iceMaxM`, scenarios with the whole glacier's volume left per year (median, min, max over the models), the model list, OGGM version, bias-correction period, credits.
- `bed.i16`: Int16 metres, row 0 north. The terrain in OGGM's glacier directory (Copernicus GLO-90 for most glaciers) minus OGGM's inverted ice thickness. Fixed over time.
- `ice.u8`: Uint8 `[scenario][keyframe][row][col]`, thickness = (v / 255)² × `iceMaxM`. Per cell, the median over the models of the distributed thickness. The viewer interpolates between keyframes.
- `check.json`: the comparison with the published runs.
- `detail.json`, `surface.u16`, `thick.u16` (from `detail.py`): the drawing grid's size (`nx`, `ny`, `cellM`, `factor`), the meta.json grid it was made for (`of`), surface in decimetres above `surfaceOffsetM` and starting thickness in decimetres, row 0 north, plus its sources and credits. `bake.py` deletes them, since a new bake can change the extent. Without them the viewer draws on OGGM's own grid.

URL parameters: `?g=<slug>&s=<ssp126|ssp245|ssp585>&y=<year>&x=<height exaggeration>`; without `x` the viewer picks ×2, or less where the relief is already tall beside the glacier's width. `window.glacierFutures` exposes `setYear`, `setScenario` and `setExag` for scripted captures.

How the ice is drawn (`web/scene.js`): the starting thickness on the drawing grid, times OGGM's share left in that place, which is each map cell's median thickness in the year over its median in 2020 (cells with under 2 m in 2020 take the nearest cell's share). The share is bilinear between OGGM's nodes and linear between keyframes, on the GPU. Ice lost since 2020 shows as a lattice over the ground it left; shadows and ambient occlusion come from a fixed low sun, baked per vertex when the page loads and whenever the height changes.

</details>

## Credits and what to cite

If you use the output, cite what it is built on. Each glacier's page lists these too.

- OGGM: Maussion et al. 2019, *Geoscientific Model Development* 12, 909–931, [doi:10.5194/gmd-12-909-2019](https://doi.org/10.5194/gmd-12-909-2019), and the OGGM version.
- OGGM standard projections v1.1 (Schuster, Schmitt, Vlug & Maussion 2026), whose setup this follows and which `check.py` compares against: [doi:10.5281/zenodo.8286064](https://doi.org/10.5281/zenodo.8286064). This is the record for all versions; the v1.1 DOI in OGGM's README, zenodo.8286066, did not resolve on 2026-12-10.
- Zekollari et al. 2024, Twenty-first century global glacier evolution under CMIP6 scenarios and the role of glacier-specific observations, *The Cryosphere* 18, 5045–5066, [doi:10.5194/tc-18-5045-2024](https://doi.org/10.5194/tc-18-5045-2024).
- CMIP6: Eyring et al. 2016, [doi:10.5194/gmd-9-1937-2016](https://doi.org/10.5194/gmd-9-1937-2016).
- W5E5 v2.0: Lange et al. 2021, [doi:10.48364/ISIMIP.342217](https://doi.org/10.48364/ISIMIP.342217).
- Randolph Glacier Inventory 6.0: RGI Consortium 2017, [doi:10.7265/N5-RGI-60](https://doi.org/10.7265/N5-RGI-60).
- Ice thickness drawn: Farinotti et al. 2019, *Nature Geoscience* 12, 168–173, [doi:10.1038/s41561-019-0300-3](https://doi.org/10.1038/s41561-019-0300-3).
- Terrain: Copernicus DEM GLO-30 for the terrain drawn, [doi:10.5270/ESA-c5d3d65](https://doi.org/10.5270/ESA-c5d3d65), and GLO-90 where OGGM's runs use it. Both: produced using Copernicus WorldDEM-30 © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, provided under COPERNICUS by the European Union and ESA.

## Related open-source projects

- [OGGM](https://github.com/OGGM/oggm) (BSD-3-Clause): the glacier model all of this runs on.
- [oggm-3dviz](https://github.com/OGGM/oggm-3dviz) and [glacier3dviz](https://github.com/OGGM/glacier3dviz) (BSD-3-Clause): OGGM's own 3D views in Python (PyVista), for images and videos from notebooks. glacier-futures is the browser counterpart.
- [OGGM-Edu](https://github.com/OGGM/oggm-edu) (BSD-3-Clause): teaching material and interactive glacier apps.
- [OGGM standard projections](https://github.com/OGGM/oggm-standard-projections-csv-files): the published per-glacier runs `check.py` compares against.
- [PyGEM](https://github.com/PyGEM-Community/PyGEM) (MIT): another global glacier evolution model.
- [IGM, the Instructed Glacier Model](https://github.com/instructed-glacier-model/igm) (GPL-3.0): 3D ice flow on the GPU.
- [GlacierDashboard](https://github.com/FAU-glacier-systems/GlacierDashboard) (FAU): an interactive 3D dashboard of Alpine glaciers to 2100, served by Python (Dash).

## Licence

Code: MIT (see `LICENSE`). The baked data in `web/glaciers/` derives from the sources above and carries their terms and citation requests.
