import os, sys, math, shutil
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops
import finals
from rend import render

HN = '/System/Library/Fonts/HelveticaNeue.ttc'
def F(sz, w='regular'):
    idx = {'regular': 0, 'bold': 1, 'light': 7, 'medium': 10}[w]
    return ImageFont.truetype(HN, sz, index=idx)

TMP = '/tmp/janus-icon-work'
os.makedirs(TMP, exist_ok=True)

# ------------------------------------------------------------------ helpers
_mask_cache = {}
def sq_mask(size):
    if size not in _mask_cache:
        p = f'{TMP}/sqmask.svg'
        if not os.path.exists(f'{TMP}/sqmask_1024.png'):
            open(p, 'w').write(f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><path d="{finals.SQ}" fill="#fff"/></svg>')
            render(p, f'{TMP}/sqmask_1024.png', 1024)
        m = Image.open(f'{TMP}/sqmask_1024.png').getchannel('A')
        _mask_cache[size] = m.resize((size, size), Image.LANCZOS)
    return _mask_cache[size]

def icon_at(png, size):
    im = Image.open(png).convert('RGBA')
    return im.resize((size, size), Image.LANCZOS)

def with_shadow(im, blur=None, off=None, alpha=110):
    s = im.width
    blur = blur or max(2, s//28); off = off if off is not None else max(1, s//40)
    pad = blur*3
    canvas = Image.new('RGBA', (s + 2*pad, s + 2*pad), (0, 0, 0, 0))
    sh = Image.new('RGBA', (s, s), (10, 8, 30, alpha))
    sh.putalpha(ImageChops.multiply(im.getchannel('A'), Image.new('L', (s, s), alpha)))
    canvas.alpha_composite(sh, (pad, pad + off))
    canvas = canvas.filter(ImageFilter.GaussianBlur(blur))
    canvas.alpha_composite(im, (pad, pad))
    return canvas, pad

def paste_icon(dst, im, x, y, shadow=True):
    if shadow:
        c, pad = with_shadow(im)
        dst.alpha_composite(c, (x - pad, y - pad))
    else:
        dst.alpha_composite(im, (x, y))

def tint(png, color):
    """Simulate iOS tinted appearance: luminance of the mono icon x tint colour."""
    im = Image.open(png).convert('RGBA')
    L = im.convert('L')
    r, g, b = color
    out = Image.merge('RGB', [L.point(lambda v, c=c: int(v * c / 255)) for c in (r, g, b)]).convert('RGBA')
    out.putalpha(im.getchannel('A'))
    return out

def gradient(w, h, stops, angle=135):
    """Linear gradient image, stops = [(t, (r,g,b)), ...]."""
    a = math.radians(angle)
    dx, dy = math.cos(a), math.sin(a)
    base = Image.new('RGB', (w, h))
    px = base.load()
    # compute on a small grid then upscale for speed
    sw, sh = max(2, w//8), max(2, h//8)
    small = Image.new('RGB', (sw, sh)); sp = small.load()
    proj = [(x*dx/sw + y*dy/sh) for x in (0, sw) for y in (0, sh)]
    lo, hi = min(proj), max(proj)
    for y in range(sh):
        for x in range(sw):
            t = ((x*dx/sw + y*dy/sh) - lo) / (hi - lo)
            for i in range(len(stops)-1):
                t0, c0 = stops[i]; t1, c1 = stops[i+1]
                if t <= t1 or i == len(stops)-2:
                    u = 0 if t1 == t0 else min(1, max(0, (t - t0)/(t1 - t0)))
                    sp[x, y] = tuple(int(c0[k] + (c1[k]-c0[k])*u) for k in range(3)); break
    return small.resize((w, h), Image.BICUBIC)

def hexrgb(h):
    h = h.lstrip('#'); return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))

def rounded_mask(w, h, r):
    m = Image.new('L', (w*2, h*2), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, w*2-1, h*2-1), r*2, fill=255)
    return m.resize((w, h), Image.LANCZOS)

def checker(w, h, c=16, a=(236, 236, 240), b=(222, 222, 228)):
    im = Image.new('RGBA', (w, h), a + (255,)); d = ImageDraw.Draw(im)
    for y in range(0, h, c):
        for x in range(0, w, c):
            if (x//c + y//c) % 2: d.rectangle((x, y, x+c-1, y+c-1), fill=b + (255,))
    return im

# ------------------------------------------------------------------ placeholder icons
GLYPHS = ['circle', 'ring', 'square', 'tri', 'lines', 'plus', 'dots', 'half', 'drop', 'bars', 'cross', 'arc']
LIGHT_BG = [('#9aa6bd', '#76839c'), ('#d7c3a6', '#b49d7c'), ('#a9c4b8', '#839f93'), ('#bfb2d3', '#9a8cb2'),
            ('#dcb0aa', '#bd8c86'), ('#a9bfd4', '#8199b0'), ('#e6cf9a', '#c6ab72'), ('#c2c2ca', '#9c9ca6')]
DARK_FG = ['#9fb3d9', '#e3c79a', '#9fd4bd', '#c4b3e6', '#eab0a8', '#9cc6e8', '#ecd38f', '#c9c9d2']

def placeholder(size, i, dark=False):
    S = size*4
    if dark:
        bg = gradient(S, S, [(0, (44, 44, 52)), (1, (24, 24, 30))], angle=90)
        fg = hexrgb(DARK_FG[i % len(DARK_FG)]) + (255,)
    else:
        a, b = LIGHT_BG[i % len(LIGHT_BG)]
        bg = gradient(S, S, [(0, hexrgb(a)), (1, hexrgb(b))], angle=90)
        fg = (255, 255, 255, 240)
    im = bg.convert('RGBA'); d = ImageDraw.Draw(im)
    c = S/2; r = S*0.2; g = GLYPHS[i % len(GLYPHS)]
    if g == 'circle': d.ellipse((c-r, c-r, c+r, c+r), fill=fg)
    elif g == 'ring': d.ellipse((c-r, c-r, c+r, c+r), outline=fg, width=int(S*0.06))
    elif g == 'square': d.rounded_rectangle((c-r, c-r, c+r, c+r), int(r*0.35), fill=fg)
    elif g == 'tri': d.polygon([(c, c-r*1.1), (c+r*1.1, c+r*0.8), (c-r*1.1, c+r*0.8)], fill=fg)
    elif g == 'lines':
        for k in range(3): d.rounded_rectangle((c-r, c-r+k*r*0.8, c+r, c-r+k*r*0.8+S*0.05), S*0.025, fill=fg)
    elif g == 'plus':
        t = S*0.07; d.rectangle((c-t, c-r, c+t, c+r), fill=fg); d.rectangle((c-r, c-t, c+r, c+t), fill=fg)
    elif g == 'dots':
        for a in range(2):
            for b in range(2):
                x, y = c-r*0.55+a*r*1.1, c-r*0.55+b*r*1.1; d.ellipse((x-r*0.38, y-r*0.38, x+r*0.38, y+r*0.38), fill=fg)
    elif g == 'half': d.pieslice((c-r, c-r, c+r, c+r), 180, 360, fill=fg); d.rectangle((c-r, c+r*0.15, c+r, c+r*0.35), fill=fg)
    elif g == 'drop': d.ellipse((c-r*0.8, c-r*0.3, c+r*0.8, c+r*1.1), fill=fg); d.polygon([(c, c-r*1.1), (c+r*0.72, c+r*0.2), (c-r*0.72, c+r*0.2)], fill=fg)
    elif g == 'bars':
        for k, hgt in enumerate([0.6, 1.2, 0.9]): d.rounded_rectangle((c-r+k*r*0.75, c+r-hgt*r*1.3, c-r+k*r*0.75+r*0.5, c+r), S*0.02, fill=fg)
    elif g == 'cross':
        d.line((c-r, c-r, c+r, c+r), fill=fg, width=int(S*0.08)); d.line((c-r, c+r, c+r, c-r), fill=fg, width=int(S*0.08))
    elif g == 'arc': d.arc((c-r, c-r, c+r, c+r), 200, 340, fill=fg, width=int(S*0.08)); d.ellipse((c-S*0.04, c-S*0.04+r*0.4, c+S*0.04, c+S*0.04+r*0.4), fill=fg)
    im = im.resize((size, size), Image.LANCZOS)
    im.putalpha(sq_mask(size))
    # glass rim highlight
    rim = Image.new('RGBA', (size, size), (255, 255, 255, 0))
    hl = gradient(size, size, [(0, (255, 255, 255)), (0.35, (0, 0, 0)), (1, (0, 0, 0))], angle=90).convert('L')
    edge = sq_mask(size).filter(ImageFilter.FIND_EDGES).point(lambda v: min(255, v*2))
    rim.putalpha(ImageChops.multiply(edge, hl.point(lambda v: int(v*0.5))))
    im.alpha_composite(rim)
    return im

NAMES = ['Notes', 'Weather', 'Clock', 'Maps', 'Music', 'Janus', 'Files', 'Books',
         'Camera', 'Mail', 'Calendar', 'Photos', 'Wallet', 'Health', 'Stocks', 'News']

def home_mock(janus_png, dark=False, W=760, H=1000):
    if dark:
        wp = gradient(W, H, [(0, (14, 18, 52)), (0.5, (46, 20, 70)), (1, (6, 26, 36))], angle=120)
    else:
        wp = gradient(W, H, [(0, (246, 176, 140)), (0.45, (172, 150, 226)), (1, (110, 184, 214))], angle=120)
    wp = wp.convert('RGBA')
    blob = Image.new('RGBA', (W, H), (0, 0, 0, 0)); bd = ImageDraw.Draw(blob)
    if dark:
        bd.ellipse((-120, 520, 420, 1060), fill=(90, 40, 160, 120)); bd.ellipse((420, -80, 900, 380), fill=(20, 110, 130, 110))
    else:
        bd.ellipse((-140, 560, 420, 1100), fill=(255, 210, 170, 150)); bd.ellipse((430, -100, 920, 360), fill=(150, 210, 240, 140))
    wp.alpha_composite(blob.filter(ImageFilter.GaussianBlur(90)))
    d = ImageDraw.Draw(wp)
    txt = (255, 255, 255)
    d.text((70, 30), '9:41', font=F(30, 'bold'), fill=txt)
    d.rounded_rectangle((W-118, 36, W-66, 60), 7, outline=txt, width=3); d.rounded_rectangle((W-113, 41, W-80, 55), 3, fill=txt)
    S, gap, left, top, pitch = 124, 52, 54, 104, 168
    k = 0
    for row in range(4):
        for col in range(4):
            x = left + col*(S+gap); y = top + row*pitch
            name = NAMES[k]
            if name == 'Janus':
                im = icon_at(janus_png, S)
            else:
                im = placeholder(S, k, dark)
            paste_icon(wp, im, x, y, shadow=True)
            f = F(21, 'medium'); tw = d.textlength(name, font=f)
            sh = Image.new('RGBA', (W, H), (0, 0, 0, 0)); ImageDraw.Draw(sh).text((x + S/2 - tw/2, y + S + 10), name, font=f, fill=(0, 0, 0, 120))
            wp.alpha_composite(sh.filter(ImageFilter.GaussianBlur(2)))
            d.text((x + S/2 - tw/2, y + S + 9), name, font=f, fill=txt)
            k += 1
    # dock
    dock_h = 168; dy = H - dock_h - 26
    glass = Image.new('RGBA', (W - 44, dock_h), (255, 255, 255, 60 if not dark else 34))
    m = rounded_mask(W - 44, dock_h, 62)
    region = wp.crop((22, dy, W - 22, dy + dock_h)).filter(ImageFilter.GaussianBlur(24))
    region.alpha_composite(glass); region.putalpha(m)
    wp.alpha_composite(region, (22, dy))
    for col in range(4):
        x = left + col*(S+gap)
        paste_icon(wp, placeholder(S, 4 + col*3, dark), x, dy + (dock_h - S)//2)
    wp.putalpha(rounded_mask(W, H, 84))
    return wp

# ------------------------------------------------------------------ sheets
SIZES = [(180, '180 px · 60pt @3x'), (120, '120 px · 60pt @2x'), (87, '87 px · 29pt @3x'), (58, '58 px · 29pt @2x')]
TINT = (255, 196, 120)

def size_strip(png, w, h, dark):
    bg = (28, 28, 32) if dark else (246, 246, 249)
    im = Image.new('RGBA', (w, h), bg + (255,))
    im.putalpha(rounded_mask(w, h, 36))
    d = ImageDraw.Draw(im)
    x = 50
    total = sum(s for s, _ in SIZES); gap = (w - 100 - total - 150) // (len(SIZES) - 1)
    for s, lab in SIZES:
        y = 34 + (180 - s)
        paste_icon(im, icon_at(png, s), x, y)
        d.text((x, 34 + 180 + 16), lab, font=F(20), fill=(170, 170, 180) if dark else (110, 110, 120))
        x += s + gap
    return im

def concept_sheet(c, pngs, layer_pngs, out):
    W, H = 2600, 2360
    sheet = Image.new('RGBA', (W, H), (238, 238, 242, 255)); d = ImageDraw.Draw(sheet)
    d.text((90, 64), f'Janus  ·  {c.title}', font=F(76, 'bold'), fill=(22, 20, 34))
    d.text((92, 168), c.tagline, font=F(32, 'light'), fill=(70, 68, 84))
    paste_icon(sheet, icon_at(pngs['default'], 800), 90, 270)
    x0 = 990
    d.text((x0, 262), 'APPEARANCES', font=F(22, 'medium'), fill=(120, 118, 134))
    tiles = [('Default', icon_at(pngs['default'], 320)), ('Dark', icon_at(pngs['dark'], 320)),
             ('Tinted · mono source', icon_at(pngs['tinted'], 320)), ('Tinted · as shown (amber)', tint(pngs['tinted'], TINT).resize((320, 320), Image.LANCZOS))]
    for i, (lab, im) in enumerate(tiles):
        x = x0 + i*400
        paste_icon(sheet, im, x, 304)
        d.text((x, 640), lab, font=F(24), fill=(60, 58, 72))
    d.text((x0, 712), 'SMALL SIZES (ACTUAL PIXELS)', font=F(22, 'medium'), fill=(120, 118, 134))
    sheet.alpha_composite(size_strip(pngs['default'], 1520, 262, False), (x0, 748))
    sheet.alpha_composite(size_strip(pngs['dark'], 1520, 262, True), (x0, 1026))
    # home screens
    y = 1400
    d.text((90, y - 44), 'HOME SCREEN · LIGHT', font=F(22, 'medium'), fill=(120, 118, 134))
    d.text((90 + 684 + 50, y - 44), 'HOME SCREEN · DARK', font=F(22, 'medium'), fill=(120, 118, 134))
    hl = home_mock(pngs['default'], False).resize((684, 900), Image.LANCZOS)
    hd = home_mock(pngs['dark'], True).resize((684, 900), Image.LANCZOS)
    sheet.alpha_composite(hl, (90, y)); sheet.alpha_composite(hd, (90 + 684 + 50, y))
    # layers
    xl = 1610
    d.text((xl, y - 44), 'LAYERS (ICON COMPOSER)', font=F(22, 'medium'), fill=(120, 118, 134))
    n = len(layer_pngs); tw = 270; g = (900 - n*tw)//max(1, n-1) if n > 1 else 0
    for i, (lab, p) in enumerate(layer_pngs):
        x = xl + i*(tw + g)
        ck = checker(tw, tw); ck.putalpha(rounded_mask(tw, tw, 28))
        sheet.alpha_composite(ck, (x, y))
        li = Image.open(p).convert('RGBA').resize((tw, tw), Image.LANCZOS)
        li.putalpha(ImageChops.multiply(li.getchannel('A'), rounded_mask(tw, tw, 28)))
        sheet.alpha_composite(li, (x, y))
        d.text((x, y + tw + 12), lab, font=F(22), fill=(60, 58, 72))
    # palette
    yp = y + 400
    d.text((xl, yp), 'PALETTE', font=F(22, 'medium'), fill=(120, 118, 134))
    for i, (hx, name) in enumerate(c.palette):
        cx = xl + (i % 2)*460; cy = yp + 44 + (i // 2)*104
        d.rounded_rectangle((cx, cy, cx + 76, cy + 76), 20, fill=hexrgb(hx), outline=(200, 200, 208), width=2)
        d.text((cx + 96, cy + 8), hx.upper(), font=F(26, 'medium'), fill=(30, 28, 40))
        d.text((cx + 96, cy + 44), name, font=F(21), fill=(100, 98, 112))
    sheet.convert('RGB').save(out, optimize=True)

def wrap(text, font, width, d):
    words, lines, cur = text.split(), [], ''
    for w in words:
        t = (cur + ' ' + w).strip()
        if d.textlength(t, font=font) <= width: cur = t
        else: lines.append(cur); cur = w
    lines.append(cur); return lines

def comparison(concepts, allpngs, current_png, out, pick):
    W, H = 2600, 1780
    sheet = Image.new('RGBA', (W, H), (238, 238, 242, 255)); d = ImageDraw.Draw(sheet)
    d.text((90, 60), 'Janus app icon · v2 finalists', font=F(72, 'bold'), fill=(22, 20, 34))
    d.text((92, 158), 'Default, dark and tinted appearances, real-pixel small sizes on light and dark.', font=F(30, 'light'), fill=(70, 68, 84))
    # current for reference
    d.text((2210, 70), 'CURRENT', font=F(20, 'medium'), fill=(120, 118, 134))
    paste_icon(sheet, icon_at(current_png, 150), 2210, 104)
    colw = 760; gx = 90
    for i, c in enumerate(concepts):
        p = allpngs[c.key]
        x = gx + i*(colw + 85)
        y = 270
        title = f'{chr(65+i)}  {c.title}'
        d.text((x, y), title, font=F(44, 'bold'), fill=(22, 20, 34))
        if c.key == pick:
            bx = x + d.textlength(title, font=F(44, 'bold')) + 24
            d.rounded_rectangle((bx, y + 6, bx + 228, y + 50), 22, fill=(90, 72, 214))
            d.text((bx + 20, y + 16), 'RECOMMENDED', font=F(22, 'bold'), fill=(255, 255, 255))
        for j, line in enumerate(wrap(c.tagline, F(25, 'light'), colw, d)):
            d.text((x, y + 64 + j*34), line, font=F(25, 'light'), fill=(80, 78, 94))
        paste_icon(sheet, icon_at(p['default'], 560), x + 100, y + 160)
        yy = y + 160 + 600
        for k, (lab, im) in enumerate([('Dark', icon_at(p['dark'], 220)), ('Tinted', tint(p['tinted'], TINT).resize((220, 220), Image.LANCZOS)),
                                       ('Mono', icon_at(p['tinted'], 220))]):
            xx = x + k*270
            paste_icon(sheet, im, xx, yy)
            d.text((xx, yy + 232), lab, font=F(22), fill=(80, 78, 94))
        ys = yy + 300
        for row, (key, dark) in enumerate([('default', False), ('dark', True)]):
            strip = Image.new('RGBA', (colw, 200), ((28, 28, 32) if dark else (250, 250, 252)) + (255,))
            strip.putalpha(rounded_mask(colw, 200, 30))
            xx = 40
            for s in (120, 87, 58, 40):
                paste_icon(strip, icon_at(p[key], s), xx, 40 + (120 - s))
                xx += s + 70
            sheet.alpha_composite(strip, (x, ys + row*220))
    sheet.convert('RGB').save(out, optimize=True)
