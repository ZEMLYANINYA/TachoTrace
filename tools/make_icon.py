"""Generates the launcher icon set into res/ (original artwork: a gauge ring + a stepped activity trace).
   Usage: python3 -I tools/make_icon.py [--preview /tmp/icon_preview.png]
   Needs Pillow. Output: res/mipmap-*/ic_launcher{,_foreground,_background,_monochrome}.png and res/mipmap-anydpi-v26/ic_launcher.xml
   Colours are the app's own tokens (assets/tokens.css, dark theme)."""
import math, os, sys
from PIL import Image, ImageDraw

BG_TOP, BG_BOT = (23, 33, 43), (11, 16, 22)   # panel-ish -> near-black
DIM, ACC, INK = (37, 57, 74, 255), (94, 230, 189, 255), (238, 246, 243, 255)
SS = 4                                          # supersampling
CX = CY = 54.0                                  # adaptive canvas is 108 x 108 dp, the safe zone is the central 66 dp

def canvas(px, bg=None):
    return Image.new('RGBA', (px * SS, px * SS), bg or (0, 0, 0, 0))

def arc(d, r, a0, a1, w, col, k):
    """round-capped arc, angles in degrees, 0 = east, clockwise (screen coordinates)"""
    box = [(CX - r) * k, (CY - r) * k, (CX + r) * k, (CY + r) * k]
    d.arc(box, a0, a1, fill=col, width=int(w * k))
    for a in (a0, a1):
        x, y = CX + r * math.cos(math.radians(a)), CY + r * math.sin(math.radians(a))
        d.ellipse([(x - w / 2) * k, (y - w / 2) * k, (x + w / 2) * k, (y + w / 2) * k], fill=col)

def trace(d, col, k, w=4.2):
    pts = [(37, 61), (44.5, 61), (44.5, 49), (52, 49), (52, 61), (58.5, 61), (58.5, 40.5), (66, 40.5), (66, 54), (72, 54)]
    d.line([(x * k, y * k) for x, y in pts], fill=col, width=int(w * k), joint='curve')
    for x, y in (pts[0], pts[-1]):
        d.ellipse([(x - w / 2) * k, (y - w / 2) * k, (x + w / 2) * k, (y + w / 2) * k], fill=col)

def foreground(px, mono=False):
    k = px * SS / 108.0
    im = canvas(px); d = ImageDraw.Draw(im)
    arc(d, 29, 135, 45, 5.2, (255, 255, 255, 90) if mono else DIM, k)          # whole gauge (dim)
    arc(d, 29, 135, 325, 5.2, (255, 255, 255, 255) if mono else ACC, k)         # filled part
    trace(d, (255, 255, 255, 255) if mono else INK, k)
    x, y = 72, 54
    if not mono: d.ellipse([(x - 3.6) * k, (y - 3.6) * k, (x + 3.6) * k, (y + 3.6) * k], fill=ACC)
    return im.resize((px, px), Image.LANCZOS)

def background(px):
    im = Image.new('RGBA', (px, px)); d = ImageDraw.Draw(im)
    for y in range(px):
        t = y / max(1, px - 1); d.line([(0, y), (px, y)], fill=tuple(int(BG_TOP[i] + (BG_BOT[i] - BG_TOP[i]) * t) for i in range(3)) + (255,))
    return im

def legacy(px, shape):
    """pre-API-26 icon: background + foreground cropped to the tile, with its own mask"""
    big = int(px * 1.32)
    fg = foreground(big * 2).resize((big, big), Image.LANCZOS)
    tile = background(px); off = (px - big) // 2
    tile.alpha_composite(fg, (off, off)) if off >= 0 else tile.alpha_composite(fg.crop((-off, -off, -off + px, -off + px)), (0, 0))
    m = Image.new('L', (px * SS, px * SS), 0); md = ImageDraw.Draw(m)
    if shape == 'round': md.ellipse([0, 0, px * SS - 1, px * SS - 1], fill=255)
    else: md.rounded_rectangle([0, 0, px * SS - 1, px * SS - 1], radius=int(px * SS * 0.22), fill=255)
    tile.putalpha(m.resize((px, px), Image.LANCZOS))
    return tile

DENS = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
ADAPTIVE = '''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
'''
def main():
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'res')
    for name, f in DENS.items():
        d = os.path.join(root, 'mipmap-' + name); os.makedirs(d, exist_ok=True)
        legacy(int(48 * f), 'square').save(os.path.join(d, 'ic_launcher.png'))
        foreground(int(108 * f)).save(os.path.join(d, 'ic_launcher_foreground.png'))
        foreground(int(108 * f), mono=True).save(os.path.join(d, 'ic_launcher_monochrome.png'))
        background(int(108 * f)).convert('RGB').save(os.path.join(d, 'ic_launcher_background.png'))
    v26 = os.path.join(root, 'mipmap-anydpi-v26'); os.makedirs(v26, exist_ok=True)
    open(os.path.join(v26, 'ic_launcher.xml'), 'w', encoding='utf-8').write(ADAPTIVE)
    if '--preview' in sys.argv:   # what a launcher would show: squircle, circle, legacy tile on dark and light wallpapers
        out = sys.argv[sys.argv.index('--preview') + 1]; S = 192
        sheet = Image.new('RGB', (S * 4 + 50, S * 2 + 30), (20, 20, 24))
        for row, wall in enumerate(((22, 24, 30), (225, 228, 232))):
            ImageDraw.Draw(sheet).rectangle([0, row * (S + 10), sheet.width, row * (S + 10) + S + 10], fill=wall)
            full = background(432); full.alpha_composite(foreground(432)); full = full.resize((S, S), Image.LANCZOS)
            for col, shape in enumerate(('round', 'squircle')):
                m = Image.new('L', (S * SS, S * SS), 0); md = ImageDraw.Draw(m)
                if shape == 'round': md.ellipse([0, 0, S * SS - 1, S * SS - 1], fill=255)
                else: md.rounded_rectangle([0, 0, S * SS - 1, S * SS - 1], radius=int(S * SS * 0.30), fill=255)
                t = full.copy(); t.putalpha(m.resize((S, S), Image.LANCZOS)); sheet.paste(t, (10 + col * (S + 10), row * (S + 10) + 5), t)
            L = legacy(S, 'square'); sheet.paste(L, (10 + 2 * (S + 10), row * (S + 10) + 5), L)
            sm = legacy(48, 'square'); sheet.paste(sm, (10 + 3 * (S + 10) + 60, row * (S + 10) + 5 + 70), sm)
        sheet.save(out)
if __name__ == '__main__': main()
