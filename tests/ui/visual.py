"""Measure offline policy transitions only in stable, control-relative regions."""
import json
import struct
import subprocess

REGIONS = ('power', 'routing', 'profile')
# The wider tablet profile row dilutes the historical opacity change to 1.946.
LIMITS = dict(power=2, routing=2, profile=1.5)
PHASES = ['before'] * 3 + ['pending'] * 6 + ['after'] * 3


def regions(frame, areas):
    # ImageMagick silently clips out-of-frame crops before resizing them.
    with frame.open('rb') as stream:
        header = stream.read(24)
    if len(header) != 24 or not header.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'):
        raise ValueError('Invalid PNG header')
    width, height = struct.unpack('>II', header[16:])
    args = ['magick', str(frame)]
    for area in areas:
        x, y = area['left'], area['top']
        w, h = area['right'] - x, area['bottom'] - y
        if min(x, y) < 0 or min(w, h) < 20 or area['right'] > width or area['bottom'] > height:
            raise ValueError('Invalid control bounds')
        args.extend(['(', '-clone', '0', '-crop', f'{w}x{h}+{x}+{y}', '+repage', '-resize', '96x48!', ')'])
    args.extend(['-delete', '0', '-depth', '8', 'gray:-'])
    pixels = subprocess.run(args, capture_output=True, check=True, timeout=15).stdout
    size = 96 * 48
    if len(pixels) != size * len(REGIONS):
        raise ValueError('Incomplete controls')
    return [pixels[i:i + size] for i in range(0, len(pixels), size)]


def metrics(trace, frames):
    meta = json.loads(trace.read_bytes())
    times = meta['times']
    if (meta['phases'] != PHASES or len(times) != len(PHASES) or len(frames) != len(PHASES)
            or len(meta['areas']) != len(REGIONS)):
        raise ValueError('Incomplete trace')
    samples = [regions(frame, meta['areas']) for frame in frames]
    gaps = [b - a for a, b in zip(times, times[1:])]
    result = dict(gapsMs=gaps, delta={})
    for name, series in zip(REGIONS, zip(*samples)):
        result['delta'][name] = [round(sum(abs(a - b) for a, b in zip(series[0], sample)) / len(sample), 3)
                                 for sample in series]
    return result


def verdict(result):
    gaps = result['gapsMs']
    if len(gaps) != 11 or min(gaps) <= 0 or max(gaps) > 750 or max(gaps[3:8]) > 250:
        return 'insufficient sampling'
    for name in REGIONS:
        series = result['delta'][name]
        if len(series) != 12 or max(series[:3]) > 0.5:
            return 'unstable baseline'
    ambiguous = False
    for name in REGIONS:
        series = result['delta'][name]
        if any(min(a, b) >= LIMITS[name] for a, b in zip(series[3:8], series[4:9])):
            return 'pending control changed: ' + name
        if max(series[3:]) >= LIMITS[name]:
            ambiguous = True
    return 'ambiguous transition' if ambiguous else 'passed'
