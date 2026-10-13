import sys, os, glob
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
import finals, sheets
from rend import render
ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
only = sys.argv[2] if len(sys.argv) > 2 else None
paths = finals.build(ROOT)
allp = {}
for c in finals.CONCEPTS:
    if only and c.key != only: continue
    p = paths[c.key]; d = os.path.join(ROOT, c.key)
    pr = {}
    for v in ['default', 'dark', 'tinted']:
        render(p[v], os.path.join(d, f'icon-{v}.png'), 1024)              # full-bleed deliverable
        pr[v] = render(p[v + '_preview'], p[v + '_preview'][:-4] + '.png', 1024)  # masked preview
    layers = []
    for f in sorted(glob.glob(os.path.join(d, 'layers', '*.svg'))):
        render(f, f[:-4] + '.png', 1024)
    names = [('background', 'background.png')] + [(os.path.basename(f)[11:-4].replace('-', ' · ', 1), os.path.basename(f))
             for f in sorted(glob.glob(os.path.join(d, 'layers', 'foreground-[0-9]*.png')))]
    layers = [(n, os.path.join(d, 'layers', f)) for n, f in names]
    sheets.concept_sheet(c, pr, layers, os.path.join(d, 'sheet.png'))
    allp[c.key] = pr
if not only:
    cur = '/tmp/janus-icon-work/current_masked.png'
    open('/tmp/janus-icon-work/current.svg', 'w').write(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../../../assets/images/icon.svg')).read())
    # mask the current icon for a fair comparison
    from PIL import Image
    render('/tmp/janus-icon-work/current.svg', '/tmp/janus-icon-work/current.png', 1024)
    im = Image.open('/tmp/janus-icon-work/current.png').convert('RGBA'); im.putalpha(sheets.sq_mask(1024)); im.save(cur)
    sheets.comparison(finals.CONCEPTS, allp, cur, os.path.join(ROOT, 'comparison.png'), pick=sys.argv[3] if len(sys.argv) > 3 else 'threshold')
