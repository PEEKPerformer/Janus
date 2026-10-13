import subprocess, os, sys
from PIL import Image, ImageDraw, ImageFont
INK = '/Applications/Inkscape.app/Contents/MacOS/inkscape'

def render(svg, png, w):
    subprocess.run([INK, svg, '--export-type=png', f'--export-filename={png}', '-w', str(w)],
                   check=True, stderr=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    return png

def font(sz, bold=False):
    path = '/System/Library/Fonts/HelveticaNeue.ttc'
    return ImageFont.truetype(path, sz, index=1 if bold else 0)

def contact(svgs, out, big=360, smalls=(58,), bg=(20,18,30), labels=None):
    """Row per svg: big render + small renders (downsampled from 1024, shown at 1x and 2x pixel zoom)."""
    rows = []
    for i, s in enumerate(svgs):
        base = s[:-4]
        render(s, base + '_1024.png', 1024)
        im = Image.open(base + '_1024.png').convert('RGBA')
        tiles = [im.resize((big, big), Image.LANCZOS)]
        for sm in smalls:
            t = im.resize((sm, sm), Image.LANCZOS)
            tiles.append(t)
            tiles.append(t.resize((sm*3, sm*3), Image.NEAREST))
        h = big + 40
        wsum = sum(t.width for t in tiles) + 20*(len(tiles)+1)
        row = Image.new('RGBA', (wsum, h), bg + (255,))
        x = 20
        for t in tiles:
            row.alpha_composite(t, (x, (h - t.height)//2 if t.height < big else 20))
            x += t.width + 20
        if labels:
            ImageDraw.Draw(row).text((x - 0, 20), '', fill='white')
            ImageDraw.Draw(row).text((24, 2), labels[i], fill=(230,230,240), font=font(16))
        rows.append(row)
    W = max(r.width for r in rows); H = sum(r.height for r in rows)
    sheet = Image.new('RGBA', (W, H), bg + (255,))
    y = 0
    for r in rows:
        sheet.alpha_composite(r, (0, y)); y += r.height
    sheet.convert('RGB').save(out)
    return out

def grid(pngs, out, cols, cell, bg=(20,18,30), labels=None, pad=16):
    rows = (len(pngs)+cols-1)//cols
    lab = 26 if labels else 0
    sheet = Image.new('RGB', (cols*(cell+pad)+pad, rows*(cell+pad+lab)+pad), bg)
    d = ImageDraw.Draw(sheet)
    for i, p in enumerate(pngs):
        im = Image.open(p).convert('RGBA').resize((cell, cell), Image.LANCZOS)
        x = pad + (i % cols)*(cell+pad); y = pad + (i//cols)*(cell+pad+lab)
        sheet.paste(im, (x, y+lab), im)
        if labels: d.text((x, y+2), labels[i], fill=(220,220,235), font=font(18))
    sheet.save(out)
    return out
