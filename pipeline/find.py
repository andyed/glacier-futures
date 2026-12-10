"""Find a glacier's RGI 6.0 id from a point on it.

    uv run python -I pipeline/find.py 46.45 8.05            # Great Aletsch
    uv run python -I pipeline/find.py 46.45 8.05 --region 11

Downloads the RGI 6.0 outlines of the point's region through OGGM (cached in
data/oggm-cache) and prints the outline that contains the point, or the
nearest ones when none does. RGI regions do not follow countries, so the
region is guessed from the point unless --region is given.
"""
import argparse
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))

# Rough boxes (lat0, lat1, lon0, lon1) for the RGI first-order regions the
# famous-glacier list touches; pass --region for anywhere else.
REGIONS = {
    '01': (52, 72, -170, -125),   # Alaska
    '02': (36, 60, -125, -104),   # Western Canada and US
    '11': (42, 48.5, -2, 20),     # Central Europe
    '16': (-25, 25, -180, 180),   # Low latitudes
    '17': (-56, -25, -80, -60),   # Southern Andes
    '18': (-48, -38, 165, 180),   # New Zealand
}


def guess_region(lat, lon):
    for reg, (a, b, c, d) in REGIONS.items():
        if a <= lat <= b and c <= lon <= d and reg != '16':
            return reg
    return '16' if abs(lat) < 25 else None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('lat', type=float)
    ap.add_argument('lon', type=float)
    ap.add_argument('--region', help='RGI first-order region, e.g. 11')
    a = ap.parse_args()

    import geopandas as gpd
    from oggm import cfg, utils
    from shapely.geometry import Point

    reg = a.region or guess_region(a.lat, a.lon)
    if reg is None:
        raise SystemExit('cannot guess the RGI region for this point; pass --region')
    cfg.initialize(logging_level='WARNING')
    cfg.PATHS['dl_cache_dir'] = os.path.join(ROOT, 'data', 'oggm-cache')
    df = gpd.read_file(utils.get_rgi_region_file(reg, version='62'))
    pt = Point(a.lon, a.lat)
    hit = df[df.contains(pt)]
    if len(hit) == 0:
        d = df.distance(pt)
        hit = df.loc[d.nsmallest(3).index]
        print('no outline contains the point; nearest:')
    for _, r in hit.iterrows():
        print(f"{r['RGIId']}\t{r['Name']}\t{r['Area']:.1f} km2\tterm {r['TermType']}\t{r['CenLat']:.3f},{r['CenLon']:.3f}")


if __name__ == '__main__':
    main()
