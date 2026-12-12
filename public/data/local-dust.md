# Local Milky Way dust extinction

The all-sky atlas and the higher-resolution Galactic plane use the posterior mean in
*A parsec-scale Galactic 3D dust map out to 1.25 kpc from the Sun*, by Gordian
Edenhofer, Catherine Zucker, Philipp Frank, Andrew K. Saydjari, Joshua S.
Speagle, Douglas Finkbeiner and Torsten Enßlin. The source is the v1.0.2
main reconstruction, `mean_and_std_healpix.fits`. The authors inferred the
field from extinction and distance estimates for 54 million stars.
[Research paper](https://doi.org/10.1051/0004-6361/202347628) ·
[Data release](https://zenodo.org/records/10658339) ·
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

## Coverage and units

The browser atlas has 256 Galactic longitude cells, 128 latitude cells and
64 logarithmic radial shells between 69 and 1,250 pc from the Sun. Each
voxel represents differential visual optical depth per kpc. The offline
conversion uses the authors' 540 nm visualization calibration
`A_V = 2.8 E_ZGR` and `tau_V = ln(10) A_V / 2.5`.

The input has 516 native radial bins and a nested NSIDE 256 HEALPix sphere
at each distance. Each reduced angular pixel uses 8 × 8 equal-solid-angle
samples. Each radial bin is the path-length-weighted average of overlapping
survey bins, preserving the input column along that footprint. The short
interval between the last native edge (1,248.1 pc) and the nominal 1,250 pc
outer boundary contributes zero survey extinction.

The source authors excluded the inner 69 pc because low-extinction bias
produced an artificial concentration there. The model also loses sensitivity
behind dense clouds where the stellar sample thins. The binary contains the
posterior mean for visualisation. The full release supplies uncertainty
estimates and posterior samples for quantitative analysis.
[Source discussion, sections 6–7 and appendix C](https://www.aanda.org/articles/aa/pdf/2024/05/aa47628-23.pdf)

## Binary layout

The file is a headerless 2,097,152-byte array. Longitude varies fastest,
increasing from 0° to 360°, followed by latitude from −90° to +90°, then
distance outwards. Values represent cell centres. Decode a byte `b` as
`0.125 * (2**(12*b/255) - 1)` in inverse kpc. Longitude wraps across 0°.
For a heliocentric point `(x,y,z)` in the app’s Galactic frame, use
`l = atan2(-z,x)` and `b_lat = asin(y/r)`.

## Galactic plane

`local-dust-plane.bin` covers all 360° of Galactic longitude and latitudes
from −15° to +15° in 1,536 × 128 cells per shell. This gives 0.234375° on
each axis, close to the area-equivalent side of a native NSIDE 256 pixel
(about 0.23°). It wraps in longitude just like the all-sky atlas. Use it
at full strength within 12° of the plane. Smoothly interpolate into the
coarser volume over the outer 3° on either side. Both maps describe the
same material.

The plane file contains gzip-compressed unsigned 8-bit differences. After
decompression, reshape to 64 × 128 × 1,536 and take the cumulative sum
modulo 256 along latitude within each shell. The resulting 12,582,912
bytes use the all-sky density formula, sample order and radial boundaries.
A worker builds a two-channel half-float texture with density and cumulative
optical depth. The numerical checks below precede the radial edge taper
and the optional Planck refinement.

All 196,608 plane sightlines conserve the rebinned source integral before
quantization. For optical depths above 0.05, quantization changes the column
by 0.19% at the median and 0.79% at the 99th percentile. The peak density
is 358.29 per kpc. Sampling the bilinearly interpolated result at the centres
of 162,816 original HEALPix pixels within ±12° gives an RMS optical-depth
error of 0.0479 and a Pearson correlation of 0.9979 against the native
integrals. This measures how well the conversion retains the reconstruction.

| Plane pixel | Native optical depth | Decoded optical depth | Strongest radial shell |
| --- | ---: | ---: | ---: |
| Coalsack (303°, −1°) | 1.388 | 1.390 | 195–205 pc |
| Cygnus (78°, +2°) | 2.224 | 2.213 | 953–997 pc |
| Galactic centre (0°, 0°) | 1.723 | 1.723 | 156–163 pc |

## Optional angular structure

`planck-structure.bin` is a modified data product derived from the
Planck Collaboration's GNILC 353 GHz dust optical-depth map, R2.01,
distributed by NASA/IPAC IRSA. Based on observations obtained with Planck,
an ESA science mission with instruments and contributions directly funded
by ESA Member States, NASA and Canada.
[Planck analysis](https://arxiv.org/abs/1605.09387) ·
[IRSA archive](https://irsa.ipac.caltech.edu/data/Planck/release_2/all-sky-maps/foregrounds.html) ·
[Source FITS](https://irsa.ipac.caltech.edu/data/Planck/release_2/all-sky-maps/maps/component-maps/foregrounds/COM_CompMap_Dust-GNILC-Model-Opacity_2048_R2.01.fits)

The conversion samples `TAU353` at nine equal-solid-angle points per
cell in an 8,192 × 1,536 grid spanning all longitudes and latitudes ±33.75°.
The sampling interval is about 2.64 arcminutes. The effective resolution
varies with the source map. The file stores one layer of the same
gzip-compressed latitude differences as the 3D plane. Devices with
smaller texture limits average 2 × 2 blocks of log factors in a worker,
repeating if needed for a 2,048-pixel limit.
Longitude increases fastest, starting at 0°, then latitude from south to
north. The two ratios of opacity to Gaussian local means (σ of 0.21° and
0.85°) contribute with exponents 0.7 and 0.45. The product is limited and
renormalized by its 0.65° local mean. Decode each byte `b` to the
dimensionless factor `2**((b - 128)/80)`. When magnified, the renderer
interpolates log factors with a Catmull–Rom spline, clamped to the encoded
range. This preserves sample centres and smooths the changes of slope
between them. It blends into bilinear sampling as the pixel footprint
approaches a map cell. Larger footprints use mipmaps and the factor tends
to unity at the latitude boundary.

These angular fluctuations modulate only the dust inside the local survey.
The renderer looks them up at each dust sample's Galactic coordinates
relative to Sol. They supply texture, never a luminous background. Planck
integrates over all distances, so assigning its fine structure to the local
3D dust is an approximation. Unrelated foreground and background features
can overlap. Disable **Fine dust detail** for the 3D reconstruction alone.

## Reproduction

The pinned Edenhofer FITS has MD5 `10c823a5fcf81b47b6e15530bcdf54dc`.
Use Python 3.11 or later with NumPy, Astropy, astropy-healpix and SciPy.
Run from the repository root after downloading the two source FITS files.

```sh
python scripts/data/prepare_local_dust.py /path/to/mean_and_std_healpix.fits
python scripts/data/prepare_local_dust.py --plane /path/to/mean_and_std_healpix.fits
python scripts/data/prepare_dust_detail.py /path/to/COM_CompMap_Dust-GNILC-Model-Opacity_2048_R2.01.fits
```

The script checks the rebinned column for every direction, reports
quantization errors and prints representative sightline integrals. NumPy
2.3.1, Astropy 8.0.3, astropy-healpix 2.0.1 and SciPy 1.16.0 produced these
SHA-256 hashes. Use the unpacked hashes for cross-platform comparisons
because compression libraries can produce different byte streams.

| File | SHA-256 |
| --- | --- |
| `local-dust-edenhofer.bin` | `81bfa27d5a9a87f2c947f23c5373a0b51d324b51dd88666cf0a947e7f0ca3204` |
| `local-dust-plane.bin` | `d7acf7402d151954644029ab7acf5dee130a5242f92a232b7473c78d508647a7` |
| Unpacked plane | `6c5ac0b457ed044a56efa3c60eb5a0c4099d0ecdd6d47b81e206ee14fb411074` |
| `planck-structure.bin` | `b8b1d1dc3126544455e83a889e279944051d96c2b13b48df7f37739b89e9ac48` |
| Unpacked Planck | `537e18f77d28be8980288c3b6737f61a399706c91b8de0399a88ecb9cd7d0a14` |

All 32,768 resampled all-sky directions conserve the native column within floating
point precision before encoding. For directions with optical depth above
0.05, the R8 encoding changes the column by 0.24% at the median and 1.06%
at the 99th percentile. The peak density is 188.05 per kpc. The following
values are integrated from 69 to 1,250 pc over the angular texel containing
the given sky position. They precede the renderer's edge blending.

| Galactic direction | Native optical depth | Decoded optical depth | Strongest radial shell |
| --- | ---: | ---: | ---: |
| Coalsack (303°, −1°) | 1.326 | 1.327 | 195–205 pc |
| Cygnus (78°, +2°) | 2.217 | 2.225 | 953–997 pc |
| Galactic centre (0°, 0°) | 1.765 | 1.768 | 156–163 pc |
| High latitude (303°, +55°) | 0.069 | 0.069 | 124–130 pc |
