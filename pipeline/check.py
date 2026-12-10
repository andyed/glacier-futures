"""Compare a baked glacier with OGGM's published standard projections.

    uv run python -I pipeline/check.py mendenhall

OGGM publishes per-glacier runs for every RGI 6.0 glacier (Schuster et al.,
OGGM standard projections v1.1, doi:10.5281/zenodo.8286064; OGGM 1.6.3, release
2025.6, W5E5, per-glacier spinup). This reads the glacier's volume from the
published runs of the same climate models (only the volume variable, over
HTTP) and prints, per scenario, the share of the 2020 volume left in 2040,
2070 and 2100: published against ours. It exits 1 if any median differs by
more than --tol points, so it can gate a bake, and writes the comparison to
web/glaciers/<slug>/check.json for the page to show.

The published runs are cached in data/<rgi>/published.csv.
"""
import argparse
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

import fsspec
import pandas as pd
import xarray as xr

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
BASE = 'https://cluster.klima.uni-bremen.de/~oggm/oggm-standard-projections/oggm_v16/2025.6/w5e5/per_glacier_spinup/CMIP6/2100'


def published(rgi, gcm, ssp):
    reg, num = rgi.split('-')[1].split('.')
    guess = int(num) // 1000 * 1000      # batches of 1000 glaciers
    fs = fsspec.filesystem('https')
    for lo in (guess, guess - 1000):     # a glacier on a batch edge may sit in the one below
        for end in (2101, 2100):         # most runs end in 2101; a few (CAMS-CSM1-0) in 2100
            url = f'{BASE}/RGI{reg}/run_hydro_w5e5_gcm_merged_{gcm}_{ssp}_bc_2000_2019_endyr{end}_Batch_{lo}_{lo + 1000}.nc'
            if not fs.exists(url):
                continue
            with fsspec.open(url, block_size=2 ** 16).open() as f, xr.open_dataset(f, engine='h5netcdf') as ds:
                if rgi not in ds.rgi_id.values:
                    break
                v = ds.volume.sel(rgi_id=rgi).sel(time=slice(2020, 2100)).load()
            return [{'gcm': gcm, 'ssp': ssp, 'year': int(t), 'volume_km3': float(x) * 1e-9}
                    for t, x in zip(v.time.values, v.values)]
    raise FileNotFoundError(f'no published run of {rgi} for {gcm} {ssp}')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('slug')
    ap.add_argument('--tol', type=float, default=3.0, help='largest allowed median difference, percentage points')
    a = ap.parse_args()
    with open(os.path.join(ROOT, 'web', 'glaciers', a.slug, 'meta.json')) as f:
        meta = json.load(f)
    cache = os.path.join(ROOT, 'data', meta['rgi'], 'published.csv')
    if os.path.exists(cache):
        df = pd.read_csv(cache)
    else:
        jobs = [(meta['rgi'], g, s['id']) for s in meta['scenarios'] for g in meta['models']]
        with ThreadPoolExecutor(8) as ex:
            df = pd.DataFrame([r for rows in ex.map(lambda j: published(*j), jobs) for r in rows])
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        df.to_csv(cache, index=False)
    base = df[df.year == 2020].set_index(['gcm', 'ssp']).volume_km3
    df['left'] = df.volume_km3 / df.set_index(['gcm', 'ssp']).index.map(base)
    worst, rows = 0.0, []
    print(f'{meta["name"]} ({meta["rgi"]}): share of the 2020 volume left, median of {len(meta["models"])} models (range)')
    for s in meta['scenarios']:
        for y in (2040, 2070, 2100):
            t = df[(df.ssp == s['id']) & (df.year == y)].left
            o, i = s['volumeLeft'], y - meta['years'][0]
            worst = max(worst, abs(t.median() - o['median'][i]) * 100)
            rows.append({'ssp': s['id'], 'year': y,
                         'published': {'median': round(float(t.median()), 4), 'min': round(float(t.min()), 4), 'max': round(float(t.max()), 4)},
                         'ours': {k: round(o[k][i], 4) for k in ('median', 'min', 'max')}})
            print(f"  {s['name']} {y}: published {t.median():.0%} ({t.min():.0%}-{t.max():.0%})"
                  f"   ours {o['median'][i]:.0%} ({o['min'][i]:.0%}-{o['max'][i]:.0%})")
    print(f'largest median difference: {worst:.1f} points (tolerance {a.tol})')
    ok = bool(worst <= a.tol)
    with open(os.path.join(ROOT, 'web', 'glaciers', a.slug, 'check.json'), 'w') as f:
        json.dump({'source': 'OGGM standard projections v1.1, OGGM 1.6.3, release 2025.6',
                   'doi': '10.5281/zenodo.8286064', 'models': len(meta['models']),
                   'worstPoints': round(float(worst), 2), 'tolerancePoints': a.tol, 'passed': ok, 'rows': rows}, f, indent=1)
    # The index says which glaciers have a check, so the pages fetch only files that exist.
    index_path = os.path.join(ROOT, 'web', 'glaciers', 'index.json')
    with open(index_path) as f:
        index = json.load(f)
    for g in index:
        if g['slug'] == a.slug:
            g['checked'] = True
    with open(index_path, 'w') as f:
        json.dump(index, f, indent=1)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
