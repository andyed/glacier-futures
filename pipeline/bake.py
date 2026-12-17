"""Bake one glacier's OGGM runs (pipeline/run.py) into a bundle the viewer loads.

    uv run python -I pipeline/bake.py RGI60-01.00709 mendenhall

Everything comes from OGGM's glacier directory and runs, so any glacier OGGM
covers works:
  - terrain: the glacier directory's DEM (Copernicus GLO-90 for most glaciers)
  - bed: terrain minus OGGM's inverted ice thickness; fixed over time
  - ice: for each scenario and year, the median over the climate models of
    each map cell's simulated thickness (distribute_2d)
  - volume left: each run's glacier volume over its own 2020 volume, the
    models' median and range per scenario and year

Output, web/glaciers/<slug>/:
  meta.json   grid, years, scenarios, volume left, models, credits, encoding, and a
              muriel.heightfield/2 header per raster file (pipeline/heightfields.py)
  bed.i16     Int16 metres, ny x nx, row 0 = north
  ice.u8      Uint8 [scenario][keyframe][row][col], one keyframe every --step years;
              thickness = (v / 255)^2 * iceMaxM (the viewer interpolates between keyframes)
and adds the glacier to web/glaciers/index.json.
"""
import argparse
import glob
import json
import os
import sys

import numpy as np
import pandas as pd
import xarray as xr

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # -I leaves the script's folder off sys.path
from heightfields import bundle_headers, check_file

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SCENARIOS = [('ssp126', 'Low', 'SSP1-2.6'), ('ssp245', 'Middle', 'SSP2-4.5'), ('ssp585', 'High', 'SSP5-8.5')]
MARGIN = 0.12      # terrain kept around the ice, as a share of the ice's extent
MIN_ICE_M = 1.0    # thinner median ice is drawn as bare rock

CREDITS = [   # `layer` places each in the viewer's Sources sheet
    {'layer': 'future', 'text': 'Glacier model: OGGM {oggm} (Maussion et al. 2019, Geoscientific Model Development 12, '
             '909-931)',
     'doi': '10.5194/gmd-12-909-2019'},
    # OGGM's README cites v1.1 as zenodo.8286066, which did not resolve on 2026-12-10;
    # 8286064 is the record for all versions.
    {'layer': 'future', 'text': 'Projection setup as in the OGGM standard projections v1.1 for OGGM 1.6.3 (Schuster, '
             'Schmitt, Vlug & Maussion 2026): CMIP6 bias-corrected to W5E5 over 2000-2019, dynamic spinup, '
             'per-glacier calibration', 'doi': '10.5281/zenodo.8286064'},
    {'layer': 'future', 'text': 'Twenty-first century global glacier evolution under CMIP6 scenarios and the role of '
             'glacier-specific observations (Zekollari et al. 2024, The Cryosphere 18, 5045-5066)',
     'doi': '10.5194/tc-18-5045-2024'},
    {'layer': 'climate', 'text': 'Climate models: CMIP6 (Eyring et al. 2016), r1i1p1f1, via OGGM\'s hosted files',
     'doi': '10.5194/gmd-9-1937-2016'},
    {'layer': 'climate', 'text': 'Baseline climate: W5E5 v2.0 (Lange et al. 2021)', 'doi': '10.48364/ISIMIP.342217'},
    {'layer': 'outline', 'text': 'Glacier outline: Randolph Glacier Inventory 6.0 (RGI Consortium 2017)',
     'doi': '10.7265/N5-RGI-60'},
]
# OGGM picks the terrain per region; Copernicus asks for this attribution.
COPERNICUS = ('Terrain: {dem}. Produced using Copernicus WorldDEM-30 (c) DLR e.V. 2010-2014 and (c) Airbus Defence '
              'and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA; all rights reserved.')

def read_json(path):
    with open(path) as f:
        return json.load(f)


def write_json(obj, path):
    with open(path, 'w', newline='\n') as f:   # same bytes on Windows
        json.dump(obj, f, indent=1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('rgi')
    ap.add_argument('slug', help='folder name under web/glaciers/, e.g. mendenhall')
    ap.add_argument('--name', help='display name (default: OGGM\'s glacier name)')
    ap.add_argument('--region', default='', help='one line under the name, e.g. "Juneau Icefield, Alaska"')
    ap.add_argument('--step', type=int, default=2, help='years between ice keyframes (volume stays yearly)')
    a = ap.parse_args()

    src = os.path.join(ROOT, 'data', a.rgi)
    info = read_json(os.path.join(src, 'glacier.json'))
    grid = xr.open_dataset(os.path.join(src, 'gridded_data.nc'))
    topo = grid.topo.values.astype('f8')
    inv = np.nan_to_num(grid.distributed_thickness.values.astype('f8'))
    bed = topo - inv

    scen, models = [], None
    stacks = []
    for ssp, label, name in SCENARIOS:
        files = sorted(glob.glob(os.path.join(src, 'runs', f'thickness-{ssp}-*.nc')))
        if not files:
            raise SystemExit(f'no runs for {ssp} in {src}/runs; run pipeline/run.py first')
        ms = [os.path.basename(f)[len(f'thickness-{ssp}-'):-3] for f in files]
        if models is None:
            models = ms
        elif ms != models:
            raise SystemExit(f'{ssp}: models differ from the first scenario')
        # distribute_2d leaves cells without ice empty (NaN): zero thickness.
        th = xr.concat([xr.open_dataset(f).simulated_thickness.fillna(0) for f in files], 'model')
        years = th.time.values.astype(int)
        med = th.median('model').values                      # year, y, x
        med[med < MIN_ICE_M] = 0
        stacks.append(med)
        vols = []
        for gcm in ms:
            v = pd.read_csv(os.path.join(src, 'runs', f'volume-{ssp}-{gcm}.csv')).set_index('year').volume_km3
            vols.append((v / v.loc[years[0]]).reindex(years).values)
        vols = np.array(vols)
        scen.append({'id': ssp, 'label': label, 'name': name, 'models': len(ms), 'volumeLeft': {
            'median': np.round(np.median(vols, 0), 4).tolist(),
            'min': np.round(vols.min(0), 4).tolist(), 'max': np.round(vols.max(0), 4).tolist()}})
        print(f'{name}: {len(ms)} models, {years[-1]} volume left {np.median(vols, 0)[-1]:.0%} '
              f'({vols.min(0)[-1]:.0%}-{vols.max(0)[-1]:.0%})')
    ice = np.stack(stacks)                                    # scenario, year, y, x
    if (len(years) - 1) % a.step:
        raise SystemExit(f'--step {a.step} does not divide {years[0]}-{years[-1]}')
    ice = ice[:, ::a.step]

    # Crop to the ice (2020, any scenario, or the glacier mask) plus a margin of terrain.
    has = (ice[:, 0] > 0).any(0) | (grid.glacier_mask.values > 0)
    rows, cols = np.where(has)
    r0, r1, c0, c1 = rows.min(), rows.max() + 1, cols.min(), cols.max() + 1
    mr, mc = int((r1 - r0) * MARGIN) + 2, int((c1 - c0) * MARGIN) + 2
    r0, r1 = max(0, r0 - mr), min(bed.shape[0], r1 + mr)
    c0, c1 = max(0, c0 - mc), min(bed.shape[1], c1 + mc)
    bed, ice = bed[r0:r1, c0:c1], ice[:, :, r0:r1, c0:c1]
    # OGGM grids are upper-left origin (row 0 = north); keep that.
    if info['dy'] > 0:
        raise SystemExit('expected an upper-left origin grid')

    # Encode with the value meta.json records, so the header (scale = iceMaxM) is the encoding exactly.
    ice_max = round(float(ice.max()), 2)
    code = np.round(np.minimum(np.sqrt(ice / ice_max), 1) * 255).astype(np.uint8)
    dest = os.path.join(ROOT, 'web', 'glaciers', a.slug)
    os.makedirs(dest, exist_ok=True)
    np.round(bed).astype('<i2').tofile(os.path.join(dest, 'bed.i16'))
    code.tofile(os.path.join(dest, 'ice.u8'))

    fmt = {'oggm': info['oggm'], 'dem': info['dem']}
    meta = {
        'name': a.name or info['name'], 'region': a.region, 'rgi': a.rgi,
        'nx': int(bed.shape[1]), 'ny': int(bed.shape[0]), 'dxM': abs(info['dx']),
        'x0': info['x0'] + c0 * info['dx'], 'y0': info['y0'] + r0 * info['dy'], 'proj4': info['proj4'],
        'years': [int(years[0]), int(years[-1])], 'step': a.step, 'iceMaxM': ice_max,
        'encoding': 'bed.i16: Int16 metres [row][col]; ice.u8: Uint8 [scenario][keyframe][row][col], '
                    'one keyframe every `step` years, '
                    'thickness = (v / 255)^2 * iceMaxM; row 0 = north',
        'scenarios': scen, 'models': models, 'oggm': info['oggm'], 'biasPeriod': info['bias_period'],
        'credits': [{**c, 'text': c['text'].format(**fmt)} for c in CREDITS] + [{'layer': 'model-terrain', 'text': (
            COPERNICUS if 'copernicus' in info['dem'].lower() else 'Terrain: {dem}, from OGGM\'s glacier directory; '
            'see its dem_source.txt for the licence and citation').format(**fmt)}],
    }
    meta['heightfields'] = bundle_headers(meta)
    check_file(os.path.join(dest, 'bed.i16'), meta['heightfields']['bed.i16'], bed)
    check_file(os.path.join(dest, 'ice.u8'), meta['heightfields']['ice.u8'], np.minimum(ice, ice_max))
    write_json(meta, os.path.join(dest, 'meta.json'))

    index_path = os.path.join(ROOT, 'web', 'glaciers', 'index.json')
    index = read_json(index_path) if os.path.exists(index_path) else []
    index = [g for g in index if g['slug'] != a.slug] + [{'slug': a.slug, 'name': meta['name'], 'rgi': a.rgi}]
    # A new bake invalidates any earlier check of this glacier.
    # The same goes for the drawing grid, which is tied to this bake's extent (rerun detail.py).
    for f in ('check.json', 'detail.json', 'surface.u16', 'thick.u16'):
        stale = os.path.join(dest, f)
        if os.path.exists(stale):
            os.remove(stale)
    write_json(sorted(index, key=lambda g: g['name']), index_path)
    size = sum(os.path.getsize(os.path.join(dest, f)) for f in os.listdir(dest)) / 1e6
    print(f'wrote web/glaciers/{a.slug}: {meta["nx"]} x {meta["ny"]} cells at {meta["dxM"]:.0f} m, {size:.1f} MB')


if __name__ == '__main__':
    main()
