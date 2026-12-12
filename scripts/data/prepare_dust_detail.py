"""Reproject relative small-scale structure from the Planck GNILC opacity.

Only relative contrast is transferred. The measurements integrate all
distances, and do not provide optical extinction or distances to clouds.
"""
import argparse
import gzip
import hashlib
from pathlib import Path

import astropy.units as u
from astropy.io import fits
from astropy_healpix import HEALPix
import numpy as np
from scipy.ndimage import gaussian_filter

from prepare_sky_references import PLANCK

TARGET = Path(__file__).resolve().parents[2] / "public/data/planck-structure.bin"
WIDTH, HEIGHT = 8192, 1536
STEP = 360 / WIDTH
CHECKSUM = "a236478b0ec459df485cecc618e3f77e02b4c251dd21c31d61d3fa1835da36b1"


def reproject(path):
    with path.open("rb") as raw:
        if hashlib.file_digest(raw, "sha256").hexdigest() != CHECKSUM:
            raise ValueError(f"Use the Planck R2.01 model opacity at {PLANCK}")
    band = np.empty((HEIGHT, WIDTH), dtype=np.float64)
    with fits.open(path, memmap=True) as hdus:
        survey = hdus[1]
        grid = HEALPix(nside=survey.header["NSIDE"], order=survey.header["ORDERING"].strip().lower())
        opacity = survey.data["TAU353"]
        # Nine solid-angle samples per cell. Work in strips to bound memory.
        lon = np.deg2rad((np.arange(3 * WIDTH) + 0.5) * STEP / 3)
        edges = np.sin(np.deg2rad((np.arange(HEIGHT + 1) - HEIGHT / 2) * STEP))
        sin_lat = edges[:-1, None] + np.diff(edges)[:, None] * (np.arange(3) + 0.5) / 3
        lat = np.arcsin(sin_lat)
        for start in range(0, HEIGHT, 32):
            rows = lat[start:start + 32]
            indices = grid.lonlat_to_healpix(lon[None, :] * u.rad, rows.reshape(-1, 1) * u.rad)
            band[start:start + len(rows)] = opacity[indices].reshape(-1, 3, WIDTH, 3).mean(axis=(1, 3))
    if not np.all(np.isfinite(band) & (band > 0)):
        raise ValueError("Invalid Planck opacity")
    return band


def detail(band):
    def smooth(values, degrees):
        return gaussian_filter(values, sigma=degrees / STEP, mode=("reflect", "wrap"))

    # Dividing by a local mean discards the sky-wide column. Retain more
    # sub-degree structure than large-scale variation already in the 3D data.
    fine = band / smooth(band, 0.21)
    broad = band / smooth(band, 0.85)
    factor = np.clip(fine**0.7 * broad**0.45, 0.35, 2.8)
    # Keep local mean modulation near unity. The byte value 128 is neutral.
    factor /= smooth(factor, 0.65)
    codes = np.rint(128 + 80 * np.log2(factor)).clip(0, 255).astype(np.uint8)
    decoded = 2 ** ((codes.astype(float) - 128) / 80)
    error = np.abs(decoded / factor - 1)
    print("Factor percentiles (1st, median, 99th)", np.quantile(decoded, [.01, .5, .99]))
    print("Mean, 99th percentile relative error", decoded.mean(), np.quantile(error, .99))
    if not (0.98 < decoded.mean() < 1.02 and np.quantile(error, .99) < 0.005):
        raise ValueError("Unbalanced or imprecise dust detail")
    print("Unpacked SHA-256", hashlib.sha256(codes.tobytes()).hexdigest())
    # Match the differential row format used by the 3D plane.
    codes[1:] -= codes[:-1]
    return gzip.compress(codes.tobytes(), compresslevel=6, mtime=0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help=PLANCK)
    parser.add_argument("--output", type=Path, default=TARGET)
    args = parser.parse_args()
    packed = detail(reproject(args.source))
    args.output.write_bytes(packed)
    print(hashlib.sha256(packed).hexdigest(), args.output)
