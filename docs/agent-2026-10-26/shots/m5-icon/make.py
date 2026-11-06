#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""
eznote icon candidates (mission 5, stream eznote-2): six directions of
"a few (3?) horizontal lines, placed and shaped deliberately".

    python3 make.py        # writes svg/ and png/ beside this file

Each candidate is a list of bars in *tile units* (the app icon's rounded
square is 1 x 1). Every size is drawn on its own pixel grid: the bars'
ends, thicknesses and gaps are rounded to whole pixels for that size (the
"pixel-snapped" small-size variant), so a 16 px bar is exactly two pixel
rows, not three half-covered ones. Round caps and brush strokes are kept
only where a bar is thick enough for them to show (6 px and up: 128 and 512); below
that a bar is a plain rectangle. The SVG for each size is written out (the
source of its PNG); the 512 px SVG is the master a designer would take on.

PNGs are rendered by librsvg (`rsvg-convert`), checked against Chromium
(m5-eznote-2.md). No dependency beyond Python's standard library and
`rsvg-convert`.
"""
import os
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
SIZES = [16, 32, 128, 512]

# The app icon's rounded square at each size: (offset, side, corner radius)
# in px. The large sizes follow macOS's grid (824 of 1024, about 80 %);
# the small ones give the tile almost the whole square, as macOS's own
# small icons do, so the lines have pixels to stand on.
TILE = {16: (1, 14, 3), 32: (2, 28, 6), 128: (12, 104, 23), 512: (50, 412, 92)}

# Light and dark: the tile, the lines, the accent, the hairline edge that
# keeps a pale tile visible on a pale page.
MODES = {
    'light': {'tile': '#f6f5f1', 'ink': '#1d1d1f', 'accent': '#2f8be6', 'edge': 'rgba(0,0,0,0.10)'},
    'dark': {'tile': '#1f1f22', 'ink': '#ededed', 'accent': '#54a8f2', 'edge': 'rgba(255,255,255,0.10)'},
}


def bar(x0, x1, t, gap=0.0, shape='square', colour='ink'):
    return {'x0': x0, 'x1': x1, 't': t, 'gap': gap, 'shape': shape, 'colour': colour}


# ==============================================================================
# The candidates
# ==============================================================================
#
# `bars` stack downward from the first; `gap` is the space above a bar.
# `cy` is where the stack's middle sits in the tile. `small` overrides the
# thickness and gaps in whole pixels at 16 and 32 px where plain rounding
# would lose the design (a heading as thick as its lines).

CANDIDATES = [
    {
        'id': 'a-note',
        'name': 'A. Note',
        'means': 'Three lines of text, the last one short where the paragraph ends: a note, nothing else.',
        'small16': 'Bars 8, 8 and 4 px long, flush left, 2 px thick and 2 px apart: holds; the half-length last line is what keeps it from a menu’s ≡.',
        'cy': 0.5,
        'bars': [
            bar(0.24, 0.76, 0.085, 0, 'round'),
            bar(0.24, 0.76, 0.085, 0.085, 'round'),
            bar(0.24, 0.53, 0.085, 0.085, 'round'),
        ],
        'small': {16: {'t': [2, 2, 2], 'gap': [0, 2, 2], 'x': [(4, 12), (4, 12), (4, 8)]}, 32: {'t': [3, 3, 3], 'gap': [0, 3, 3]}},
    },
    {
        'id': 'b-heading',
        'name': 'B. Heading',
        'means': 'A short heavy bar over two light lines: a heading and its paragraph, Markdown’s shape (# Title, then text).',
        'small16': 'A 5 × 3 px heading over two 8 px hairlines (1 px): the only one whose weights differ at 16 px, and the faintest.',
        'cy': 0.5,
        'bars': [
            bar(0.24, 0.56, 0.11, 0, 'round'),
            bar(0.24, 0.76, 0.055, 0.12, 'round'),
            bar(0.24, 0.76, 0.055, 0.075, 'round'),
        ],
        'small': {16: {'t': [3, 1, 1], 'gap': [0, 2, 2], 'x': [(4, 9), (4, 12), (4, 12)]}, 32: {'t': [5, 2, 2], 'gap': [0, 4, 3]}},
    },
    {
        'id': 'c-e',
        'name': 'C. The e',
        'means': 'Long, shorter, long, flush left and close: the letter e of “ez” without its spine, so the branding is there only for who looks.',
        'small16': 'Bars 8, 5 and 8 px long, flush left, 2 px apart: the middle one clearly shorter, so it reads as an E (A’s mirror: there the last line is short).',
        'cy': 0.5,
        'bars': [
            bar(0.26, 0.74, 0.10, 0, 'square'),
            bar(0.26, 0.62, 0.10, 0.08, 'square'),
            bar(0.26, 0.74, 0.10, 0.08, 'square'),
        ],
        'small': {16: {'t': [2, 2, 2], 'gap': [0, 2, 2], 'x': [(4, 12), (4, 9), (4, 12)]}, 32: {'t': [4, 4, 4], 'gap': [0, 3, 3]}},
    },
    {
        'id': 'd-three',
        'name': 'D. Three strokes',
        'means': 'Three brush strokes, the middle shortest and the bottom longest, as the Chinese character for three (three horizontal strokes) is written: the hand that writes the note.',
        'small16': 'Plain bars 6, 4 and 10 px, centred (the taper is under a pixel): the long bottom stroke keeps the three-strokes silhouette; the calligraphy is gone.',
        'cy': 0.5,
        'bars': [
            bar(0.30, 0.70, 0.085, 0, 'brush'),
            bar(0.34, 0.66, 0.08, 0.085, 'brush'),
            bar(0.20, 0.80, 0.10, 0.10, 'brush'),
        ],
        'small': {16: {'t': [2, 2, 2], 'gap': [0, 2, 2], 'x': [(5, 11), (6, 10), (3, 13)]}, 32: {'t': [3, 3, 4], 'gap': [0, 3, 3]}},
    },
    {
        'id': 'e-live',
        'name': 'E. The line being written',
        'means': 'Two lines written and a third, short, in the accent blue: the line being written now, by you or by someone with you live.',
        'small16': 'A’s bars, the third blue: at 16 px only the colour tells it from A; in a monochrome menu bar it is A.',
        'cy': 0.5,
        'bars': [
            bar(0.24, 0.76, 0.085, 0, 'round'),
            bar(0.24, 0.76, 0.085, 0.085, 'round'),
            bar(0.24, 0.45, 0.085, 0.085, 'round', 'accent'),
        ],
        'small': {16: {'t': [2, 2, 2], 'gap': [0, 2, 2], 'x': [(4, 12), (4, 12), (4, 8)]}, 32: {'t': [3, 3, 3], 'gap': [0, 3, 3]}},
    },
    {
        'id': 'f-haiku',
        'name': 'F. Haiku',
        'means': 'Three centred lines in the lengths 5 : 7 : 5, a haiku’s three lines: a short text, made with care.',
        'small16': 'Bars 6, 10 and 6 px, centred: the long middle line sets it apart from D (long at the bottom) and from the flush-left A, C, E.',
        'cy': 0.5,
        'bars': [
            bar(0.31, 0.69, 0.085, 0, 'round'),
            bar(0.235, 0.765, 0.085, 0.085, 'round'),
            bar(0.31, 0.69, 0.085, 0.085, 'round'),
        ],
        'small': {16: {'t': [2, 2, 2], 'gap': [0, 2, 2], 'x': [(5, 11), (3, 13), (5, 11)]}, 32: {'t': [3, 3, 3], 'gap': [0, 3, 3]}},
    },
]


# ==============================================================================
# Drawing
# ==============================================================================

def snapped(candidate, size, origin, scale):
    """The bars in whole px: ends rounded, thicknesses and gaps from the
    small-size table (16, 32) or rounded (at least 1 px), the stack centred
    on `cy` and its top on a whole row."""
    bars = candidate['bars']
    override = candidate.get('small', {}).get(size)
    ts = override['t'] if override else [max(1, round(b['t'] * scale)) for b in bars]
    gaps = override['gap'] if override else [0 if i == 0 else max(1, round(b['gap'] * scale)) for i, b in enumerate(bars)]
    height = sum(ts) + sum(gaps)
    top = round(origin[1] + candidate['cy'] * scale - height / 2)
    out = []
    y = top
    for b, t, g in zip(bars, ts, gaps):
        y += g
        x0 = round(origin[0] + b['x0'] * scale)
        x1 = round(origin[0] + b['x1'] * scale)
        if override and 'x' in override:
            # Drawn by hand at this size: the bars' spans in the square's
            # own pixels (the same for the tile and the bare glyph).
            x0, x1 = override['x'][len(out)]
        out.append({**b, 'x0': x0, 'x1': x1, 'y': y, 'T': t})
        y += t
    return out


def brush(x0, x1, y, t):
    """A brush stroke: entered a little under full weight with a round
    start, swelling to full weight a third of the way along, lifting to
    about half at a round end. Every join is tangent (no kink at a cap)."""
    cy = y + t / 2
    length = x1 - x0
    a = 0.40 * t   # half-thickness at the start
    m = 0.50 * t   # at the swell
    e = 0.22 * t   # at the end
    s0 = x0 + a    # the start cap's centre
    s1 = x1 - e    # the end cap's centre
    sx = x0 + 0.32 * length
    span = s1 - s0
    return (
        f'M{s0:.2f},{cy - a:.2f} '
        f'C{s0 + 0.10 * span:.2f},{cy - a:.2f} {sx - 0.12 * span:.2f},{cy - m:.2f} {sx:.2f},{cy - m:.2f} '
        f'C{sx + 0.30 * span:.2f},{cy - m:.2f} {s1 - 0.10 * span:.2f},{cy - e:.2f} {s1:.2f},{cy - e:.2f} '
        f'A{e:.2f},{e:.2f} 0 0 1 {s1:.2f},{cy + e:.2f} '
        f'C{s1 - 0.10 * span:.2f},{cy + e:.2f} {sx + 0.30 * span:.2f},{cy + m:.2f} {sx:.2f},{cy + m:.2f} '
        f'C{sx - 0.12 * span:.2f},{cy + m:.2f} {s0 + 0.10 * span:.2f},{cy + a:.2f} {s0:.2f},{cy + a:.2f} '
        f'A{a:.2f},{a:.2f} 0 0 1 {s0:.2f},{cy - a:.2f} Z'
    )


def bars_svg(bars, colours):
    parts = []
    for b in bars:
        fill = colours[b['colour']]
        x0, x1, y, t = b['x0'], b['x1'], b['y'], b['T']
        if b['shape'] == 'brush' and t >= 6:
            parts.append(f'<path d="{brush(x0, x1, y, t)}" fill="{fill}"/>')
        elif b['shape'] == 'round' and t >= 6:
            parts.append(f'<rect x="{x0}" y="{y}" width="{x1 - x0}" height="{t}" rx="{t / 2:g}" fill="{fill}"/>')
        else:
            parts.append(f'<rect x="{x0}" y="{y}" width="{x1 - x0}" height="{t}" fill="{fill}"/>')
    return '\n  '.join(parts)


def app_svg(candidate, size, mode):
    """The app icon: the rounded square, the lines on it."""
    c = MODES[mode]
    off, side, radius = TILE[size]
    bars = snapped(candidate, size, (off, off), side)
    body = bars_svg(bars, c)
    # A bleeding design is clipped by the tile's own shape.
    clip = ''
    group_open, group_close = '', ''
    if candidate.get('bleed'):
        clip = f'<clipPath id="t"><rect x="{off}" y="{off}" width="{side}" height="{side}" rx="{radius}"/></clipPath>'
        group_open, group_close = '<g clip-path="url(#t)">', '</g>'
    # The hairline edge is half a pixel inside the tile at every size.
    edge_w = 1 if size <= 128 else 2
    inset = edge_w / 2
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">
  <defs>{clip}</defs>
  <rect x="{off}" y="{off}" width="{side}" height="{side}" rx="{radius}" fill="{c['tile']}"/>
  {group_open}{body}{group_close}
  <rect x="{off + inset}" y="{off + inset}" width="{side - edge_w}" height="{side - edge_w}" rx="{radius - inset}" fill="none" stroke="{c['edge']}" stroke-width="{edge_w}"/>
</svg>
'''


def bare_svg(candidate, size, mode):
    """The lines alone, filling most of the square (a menu bar, a favicon,
    a monochrome mark)."""
    c = MODES[mode]
    bars = candidate['bars']
    x0 = min(b['x0'] for b in bars)
    x1 = max(b['x1'] for b in bars)
    # The glyph's width to 76 % of the square (all of it for a bleed):
    # wider, and the bars, scaled with it, turn into a menu's ≡.
    target = 1.0 if candidate.get('bleed') else 0.76
    scale = size * target / (x1 - x0)
    origin_x = (size - (x1 - x0) * scale) / 2 - x0 * scale
    # Vertically: the stack centred in the square, not at the tile's `cy`.
    shifted = {**candidate, 'cy': 0.5}
    # The small-size table is for the tile's scale; the bare glyph is
    # larger, so its thicknesses are rounded from the design instead,
    # except at 16 and 32 where the tables are kept (whole pixels).
    snapped_bars = snapped(shifted, size, (origin_x, size / 2 - 0.5 * scale), scale)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">
  {bars_svg(snapped_bars, c)}
</svg>
'''


def main():
    svg_dir = os.path.join(HERE, 'svg')
    png_dir = os.path.join(HERE, 'png')
    os.makedirs(svg_dir, exist_ok=True)
    os.makedirs(png_dir, exist_ok=True)
    for candidate in CANDIDATES:
        for form, draw in (('app', app_svg), ('bare', bare_svg)):
            for mode in MODES:
                for size in SIZES:
                    name = f'{candidate["id"]}-{form}-{mode}-{size}'
                    svg_path = os.path.join(svg_dir, name + '.svg')
                    with open(svg_path, 'w') as f:
                        f.write(draw(candidate, size, mode))
                    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', os.path.join(png_dir, name + '.png'), svg_path], check=True)
    # The contact sheet's text comes from here, so the page and the
    # candidates cannot disagree.
    with open(os.path.join(HERE, 'candidates.js'), 'w') as f:
        import json
        rows = [{k: c[k] for k in ('id', 'name', 'means', 'small16')} for c in CANDIDATES]
        f.write('// Written by make.py.\nwindow.CANDIDATES = ' + json.dumps(rows, indent=2, ensure_ascii=False) + ';\nwindow.SIZES = ' + json.dumps(SIZES) + ';\n')


if __name__ == '__main__':
    main()
