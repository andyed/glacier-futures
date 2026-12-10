"""Run OGGM for one glacier under CMIP6 scenarios and spread each run onto a map.

    uv run python -I pipeline/run.py RGI60-01.00709
    uv run python -I pipeline/run.py RGI60-01.00709 --gcms MRI-ESM2-0,NorESM2-MM --ssps ssp126,ssp585

For each climate model and scenario: cut the model's monthly climate at the
glacier (cmip6_point.py), bias-correct it to W5E5 over 2000-2019 as OGGM's
standard projections do, run OGGM from its historical dynamic spinup to 2100,
and distribute the run onto the glacier's map with OGGM's distribute_2d.

Output, data/<rgi>/ (gitignored):
    climate/                  the CMIP6 point cuts
    runs/thickness-<ssp>-<gcm>.nc   simulated_thickness (time, y, x), metres
    runs/volume-<ssp>-<gcm>.csv     the run's glacier volume per year
    gridded_data.nc           OGGM's map: terrain (Copernicus GLO-90), glacier mask, ice thickness
    glacier.json              name, centre, grid, OGGM version and prepro source
Runs already on disk are kept; delete their files to rerun them.
"""
import argparse
import json
import os
import shutil
import sys

import pandas as pd
import xarray as xr

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cmip6_point

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
Y0, Y1 = 2020, 2100
BIAS_PERIOD = ('2000', '2019')   # OGGM standard projections; the task's own default is 1961-1990


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('rgi', help='RGI 6.0 id, e.g. RGI60-01.00709 (Mendenhall Glacier)')
    ap.add_argument('--gcms', default=','.join(cmip6_point.GCMS))
    ap.add_argument('--ssps', default=','.join(cmip6_point.SSPS))
    ap.add_argument('--border', type=int, default=80, help='prepro border in grid cells (80 or 160)')
    a = ap.parse_args()

    from oggm import DEFAULT_BASE_URL, __version__, cfg, tasks, workflow
    from oggm.sandbox import distribute_2d
    from oggm.shop import gcm_climate

    out = os.path.join(ROOT, 'data', a.rgi)
    runs = os.path.join(out, 'runs')
    os.makedirs(runs, exist_ok=True)
    cfg.initialize(logging_level='WARNING')
    cfg.PATHS['working_dir'] = os.path.join(out, 'oggm')
    cfg.PATHS['dl_cache_dir'] = os.path.join(ROOT, 'data', 'oggm-cache')
    cfg.PARAMS['use_multiprocessing'] = False

    # Calibrated glacier directory with the historical dynamic spinup, as in
    # OGGM's distribute_flowline tutorial.
    gdir = workflow.init_glacier_directories([a.rgi], prepro_base_url=DEFAULT_BASE_URL,
                                             from_prepro_level=4, prepro_border=a.border)[0]
    print(f'{gdir.rgi_id} {gdir.name}: {gdir.rgi_area_km2:.1f} km2, grid {gdir.grid.nx} x {gdir.grid.ny} at {gdir.grid.dx:.0f} m')

    distribute_2d.add_smoothed_glacier_topo(gdir)
    tasks.distribute_thickness_per_altitude(gdir)
    distribute_2d.assign_points_to_band(gdir)
    shutil.copy(gdir.get_filepath('gridded_data'), os.path.join(out, 'gridded_data.nc'))
    g = gdir.grid
    with open(os.path.join(gdir.dir, 'dem_source.txt')) as f:
        dem_source = f.readline().strip()
    info = {'rgi': a.rgi, 'name': gdir.name, 'cenlat': gdir.cenlat, 'cenlon': gdir.cenlon,
            'area_km2': gdir.rgi_area_km2, 'rgi_date': gdir.rgi_date, 'dem': dem_source,
            'proj4': g.proj.srs, 'nx': g.nx, 'ny': g.ny, 'dx': g.dx, 'dy': g.dy, 'x0': g.x0, 'y0': g.y0,
            'oggm': __version__, 'prepro': DEFAULT_BASE_URL, 'border': a.border,
            'bias_period': list(BIAS_PERIOD), 'years': [Y0, Y1]}
    with open(os.path.join(out, 'glacier.json'), 'w') as f:
        json.dump(info, f, indent=1)

    climate = os.path.join(out, 'climate')
    for ssp in a.ssps.split(','):
        for gcm in a.gcms.split(','):
            dest = os.path.join(runs, f'thickness-{ssp}-{gcm}.nc')
            vcsv = os.path.join(runs, f'volume-{ssp}-{gcm}.csv')
            if os.path.exists(dest) and os.path.exists(vcsv):
                continue
            tf = cmip6_point.cut(gcm, ssp, 'tas', gdir.cenlat, gdir.cenlon, climate)
            pf = cmip6_point.cut(gcm, ssp, 'pr', gdir.cenlat, gdir.cenlon, climate)
            sfx = f'_{gcm}_{ssp}'
            gcm_climate.process_cmip_data(gdir, fpath_temp=tf, fpath_precip=pf, filesuffix=sfx,
                                          year_range=BIAS_PERIOD)
            tasks.run_from_climate_data(gdir, ys=Y0, ye=Y1, climate_filename='gcm_data',
                                        climate_input_filesuffix=sfx, init_model_filesuffix='_spinup_historical',
                                        output_filesuffix=sfx, store_fl_diagnostics=True)
            ds = distribute_2d.distribute_thickness_from_simulation(
                gdir, input_filesuffix=sfx, ys=Y0, ye=Y1, output_filesuffix=sfx,
                rolling_mean_smoothing=7, fl_thickness_threshold=1)   # the tutorial's smoothing
            ds.sel(time=slice(Y0, Y1))[['simulated_thickness']].to_netcdf(dest)
            with xr.open_dataset(gdir.get_filepath('model_diagnostics', filesuffix=sfx)) as d:
                vol = d.volume_m3.sel(time=slice(Y0, Y1)).load()
            pd.DataFrame({'year': vol.time.values.astype(int), 'volume_km3': vol.values * 1e-9}).to_csv(vcsv, index=False)
            print(f'{ssp} {gcm}: {vol.values[0] * 1e-9:.2f} -> {vol.values[-1] * 1e-9:.2f} km3', flush=True)
    print('done')


if __name__ == '__main__':
    main()
