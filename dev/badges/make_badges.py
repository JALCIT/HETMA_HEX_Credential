"""Redraws the three HEx badges as vector art (SVG, text as outlines) and exports
transparent PNGs. Geometry and colours were measured from the original 512px badge art.

    python3 dev/badges/make_badges.py OUT_DIR
"""
import math, os, subprocess, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

NAVY, LIME, GREEN, WHITE = '#03213A', '#CFDD2F', '#5B7F58', '#FFFFFF'
FONTS = {
    'hetma': '/usr/share/fonts/opentype/inter/Inter-Black.otf',
    'hex': '/usr/share/fonts/truetype/google-fonts/ofl/archivoblack/ArchivoBlack-Regular.ttf',
    'label': '/usr/share/fonts/opentype/inter/Inter-Bold.otf',
}
_fonts = {}


def text_path(text, font_key, cx, baseline, cap_height, max_width=None, tracking=0.0):
    """SVG path data for `text`, centred on cx, scaled so capitals are cap_height tall."""
    f = _fonts.setdefault(font_key, TTFont(FONTS[font_key]))
    gs, cmap, hmtx = f.getGlyphSet(), f.getBestCmap(), f['hmtx']
    cap = getattr(f['OS/2'], 'sCapHeight', 0) or f['head'].unitsPerEm * 0.7
    names = [cmap[ord(ch)] for ch in text]
    track = tracking * f['head'].unitsPerEm
    width = sum(hmtx[n][0] for n in names) + track * (len(names) - 1)
    # trim side bearings so the ink, not the advance box, is centred
    bp = BoundsPen(gs); x = 0
    for n in names:
        gs[n].draw(TransformPen(bp, (1, 0, 0, 1, x, 0))); x += hmtx[n][0] + track
    xmin, _, xmax, _ = bp.bounds
    s = cap_height / cap
    if max_width and (xmax - xmin) * s > max_width:
        s = max_width / (xmax - xmin)
    ox = cx - (xmin + xmax) / 2 * s
    pen = SVGPathPen(gs); x = 0
    for n in names:
        gs[n].draw(TransformPen(pen, (s, 0, 0, -s, ox + x * s, baseline))); x += hmtx[n][0] + track
    return pen.getCommands()


# Pointy-top hexagon, stretched tall like the original badge (512 x 512 canvas).
OUTER = [(256, 8), (432, 110), (432, 402), (256, 504), (80, 402), (80, 110)]


def inset(poly, d):
    """Polygon offset inward by d (convex, any orientation)."""
    n = len(poly)
    area = sum(poly[i][0] * poly[(i + 1) % n][1] - poly[(i + 1) % n][0] * poly[i][1] for i in range(n))
    sign = 1 if area > 0 else -1
    lines = []
    for i in range(n):
        (x1, y1), (x2, y2) = poly[i], poly[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        L = math.hypot(dx, dy)
        nx, ny = -dy / L * sign, dx / L * sign  # inward normal
        lines.append(((x1 + nx * d, y1 + ny * d), (dx, dy)))
    out = []
    for i in range(n):
        (p, r), (q, s) = lines[i - 1], lines[i]
        cross = r[0] * s[1] - r[1] * s[0]
        t = ((q[0] - p[0]) * s[1] - (q[1] - p[1]) * s[0]) / cross
        out.append((p[0] + t * r[0], p[1] + t * r[1]))
    return out


pts = lambda poly: ' '.join(f'{x:.2f},{y:.2f}' for x, y in poly)


def icon_basic():
    # Three stacked layers (a flattened diamond and two chevrons below it).
    out = []
    for cy in (226, 200, 172):  # bottom first; each layer's white outline cuts the one below
        d = [(256, cy - 32), (326, cy), (256, cy + 32), (186, cy)]
        out.append(f'<polygon points="{pts(d)}" fill="{GREEN}" stroke="{WHITE}" stroke-width="7" stroke-linejoin="round"/>')
    return '\n  '.join(out)


def icon_networking():
    c = (256, 204)
    nodes = [(256, 150), (204, 176), (308, 176), (196, 226), (316, 226)]
    lines = ''.join(f'<line x1="{c[0]}" y1="{c[1]}" x2="{x}" y2="{y}" stroke="{GREEN}" stroke-width="7" stroke-linecap="round"/>' for x, y in nodes)
    dots = ''.join(f'<circle cx="{x}" cy="{y}" r="13" fill="{GREEN}"/>' for x, y in nodes)
    return f'{lines}\n  {dots}\n  <circle cx="{c[0]}" cy="{c[1]}" r="24" fill="{GREEN}"/>'


def icon_audio():
    heights = [34, 58, 84, 104, 120, 104, 84, 58, 34]
    out = []
    for k, h in enumerate(heights):
        x = 256 + (k - 4) * 21
        out.append(f'<rect x="{x - 6.5}" y="{200 - h / 2:.1f}" width="13" height="{h}" rx="6.5" fill="{GREEN}"/>')
    return '\n  '.join(out)


def badge_svg(label, icon):
    navy_c, white_c, lime_c, banner_c = inset(OUTER, 9), inset(OUTER, 23), inset(OUTER, 30), inset(OUTER, 42)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <title>HETMA HEx {label.title()} badge</title>
  <defs><clipPath id="banner"><rect x="0" y="364" width="512" height="148"/></clipPath></defs>
  <polygon points="{pts(navy_c)}" fill="{NAVY}" stroke="{NAVY}" stroke-width="18" stroke-linejoin="round"/>
  <polygon points="{pts(white_c)}" fill="{WHITE}" stroke="{WHITE}" stroke-width="10" stroke-linejoin="round"/>
  <polygon points="{pts(lime_c)}" fill="none" stroke="{LIME}" stroke-width="8" stroke-linejoin="round"/>
  <polygon points="{pts(banner_c)}" fill="{NAVY}" stroke="{NAVY}" stroke-width="4" stroke-linejoin="round" clip-path="url(#banner)"/>
  <path d="{text_path('HETMA', 'hetma', 256, 132, 28, tracking=0.01)}" fill="{NAVY}"/>
  {icon}
  <path d="{text_path('HEx', 'hex', 256, 356, 84, max_width=268)}" fill="{NAVY}"/>
  <path d="{text_path(label, 'label', 256, 401, 24, max_width=196, tracking=0.02)}" fill="{WHITE}"/>
</svg>
'''


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else '.'
    os.makedirs(out, exist_ok=True)
    for key, label, icon in [('basic', 'BASIC', icon_basic()), ('networking', 'NETWORKING', icon_networking()), ('audio', 'AUDIO', icon_audio())]:
        svg = os.path.join(out, f'HEx-{label.title()}-badge.svg')
        open(svg, 'w').write(badge_svg(label, icon))
        for size in (2048, 1024, 512):
            png = os.path.join(out, f'HEx-{label.title()}-badge-{size}.png')
            subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', png, svg], check=True)
        print('made', key)
