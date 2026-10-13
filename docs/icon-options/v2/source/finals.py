"""Final three Janus icon concepts -> layered SVGs + variants.

Each concept exposes:
  defs(v)            shared <defs> for variant v in {default, dark, tinted}
  background(v)      SVG body of the background layer
  parts(v)           ordered list of (name, body) foreground glass layers
All geometry lives on a 1024 x 1024 canvas, full bleed (iOS applies the mask).
"""
import math, os, sys
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
from geom import fmt, mirror_half, ios_squircle
import profiles as P

CX = 512
SQ = ios_squircle()


def arch(cx, w, top, bot):
    return (f"M {fmt(cx-w)} {fmt(bot)} L {fmt(cx-w)} {fmt(top+w)} "
            f"A {fmt(w)} {fmt(w)} 0 0 1 {fmt(cx+w)} {fmt(top+w)} L {fmt(cx+w)} {fmt(bot)} Z")


# ---------------------------------------------------------------- Threshold
class Threshold:
    key = 'threshold'
    title = 'Threshold'
    tagline = 'Janus standing in a doorway of light: dusk on one side, dawn on the other.'
    K, DW, DTOP, SILL, FLARE = 0.72, 262, 170, 818, 160
    palette = [('#FF4F1F', 'Ember (Reddit side)'), ('#FF8A5C', 'Dusk'), ('#CBB6FF', 'Lintel light'),
               ('#5EE9C3', 'Dawn'), ('#00B386', 'Verdant (Lemmy side)'), ('#2E2380', 'Wall (default)'),
               ('#0A0716', 'Wall (dark)'), ('#1E1650', 'Figure')]

    def __init__(self):
        top = self.SILL - 750*self.K
        st, sg = P.right_half(k=self.K, top=top)
        self.bust = mirror_half(st, sg)
        self.door = arch(CX, self.DW, self.DTOP, self.SILL)
        self.bloom = arch(CX, self.DW+8, self.DTOP-8, self.SILL)
        dw, fl, bw = self.DW, self.FLARE, 250*self.K
        self.spill = f"M {CX-dw} {self.SILL} L {CX+dw} {self.SILL} L {CX+dw+fl} 1024 L {CX-dw-fl} 1024 Z"
        self.shadow = f"M {fmt(CX-bw)} {self.SILL} L {fmt(CX+bw)} {self.SILL} L {fmt(CX+bw*1.35)} 1024 L {fmt(CX-bw*1.35)} 1024 Z"

    def defs(self, v):
        if v == 'tinted':
            light = ('<linearGradient id="lh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/>'
                     '<stop offset="1" stop-color="#c8c8c8"/></linearGradient>')
            spillc = '<linearGradient id="spillc" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#bdbdbd"/><stop offset="1" stop-color="#bdbdbd"/></linearGradient>'
            wall = '<radialGradient id="wall" cx=".5" cy=".38" r=".85"><stop offset="0" stop-color="#161616"/><stop offset="1" stop-color="#000"/></radialGradient>'
            ink = '<linearGradient id="ink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#000"/></linearGradient>'
            core = '<radialGradient id="core" cx=".5" cy=".38" r=".55"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>'
        else:
            light = ('<linearGradient id="lh" x1="0" y1="0" x2="1" y2="0"><stop offset=".08" stop-color="#ff4f1f"/>'
                     '<stop offset=".3" stop-color="#ff8a5c"/><stop offset=".5" stop-color="#cbb6ff"/>'
                     '<stop offset=".7" stop-color="#5ee9c3"/><stop offset=".92" stop-color="#00b386"/></linearGradient>')
            spillc = ('<linearGradient id="spillc" x1="0" y1="0" x2="1" y2="0"><stop offset=".1" stop-color="#ff6a33"/>'
                      '<stop offset=".5" stop-color="#b9a2ff"/><stop offset=".9" stop-color="#18c996"/></linearGradient>')
            if v == 'dark':
                wall = '<radialGradient id="wall" cx=".5" cy=".38" r=".85"><stop offset="0" stop-color="#16112e"/><stop offset="1" stop-color="#050409"/></radialGradient>'
            else:
                wall = '<radialGradient id="wall" cx=".5" cy=".38" r=".85"><stop offset="0" stop-color="#3a2c94"/><stop offset="1" stop-color="#140e38"/></radialGradient>'
            ink = '<linearGradient id="ink" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#211852"/><stop offset="1" stop-color="#0c0820"/></linearGradient>'
            core = ('<radialGradient id="core" cx=".5" cy=".38" r=".55"><stop offset="0" stop-color="#fff" stop-opacity=".85"/>'
                    '<stop offset=".5" stop-color="#fff" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>')
        return (light + spillc + wall + ink + core +
                '<filter id="bloom" x="-.4" y="-.4" width="1.8" height="1.8"><feGaussianBlur stdDeviation="36"/></filter>'
                '<filter id="spillblur" x="-.2" y="-.2" width="1.4" height="1.4"><feGaussianBlur stdDeviation="8"/></filter>'
                '<filter id="shblur" x="-.3" y="-.3" width="1.6" height="1.6"><feGaussianBlur stdDeviation="9"/></filter>'
                '<linearGradient id="spillfade" x1="0" y1="0" x2="0" y2="1"><stop offset=".8" stop-color="#fff" stop-opacity=".7"/>'
                '<stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>'
                '<mask id="spm"><rect width="1024" height="1024" fill="url(#spillfade)"/></mask>'
                f'<mask id="figcut"><rect width="1024" height="1024" fill="#fff"/><path d="{self.bust}" fill="#000"/></mask>')

    def background(self, v):
        bloom_op = {'default': .6, 'dark': .5, 'tinted': .35}[v]
        shadow_fill = '#000' if v == 'tinted' else '#0c0820'
        bloom = f'<path d="{self.bloom}" fill="url(#lh)" filter="url(#bloom)" opacity="{bloom_op}"/>'
        if v == 'tinted':  # keep the figure a true cut-out: no glow behind it
            bloom = f'<g mask="url(#figcut)">{bloom}</g>'
        return (f'<rect width="1024" height="1024" fill="url(#wall)"/>' + bloom +
                f'<g mask="url(#spm)"><path d="{self.spill}" fill="url(#spillc)" filter="url(#spillblur)"/>'
                f'<path d="{self.shadow}" fill="{shadow_fill}" opacity=".75" filter="url(#shblur)"/></g>')

    def parts(self, v):
        if v == 'tinted':
            # mono glyph: the doorway with the figure cut out (figure = background)
            return [('door', f'<path d="{self.door}" fill="url(#lh)" mask="url(#figcut)"/>')]
        return [('door', f'<path d="{self.door}" fill="url(#lh)"/><path d="{self.door}" fill="url(#core)"/>'),
                ('figure', f'<path d="{self.bust}" fill="url(#ink)"/>')]


# ---------------------------------------------------------------- Patina
class Patina:
    key = 'patina'
    title = 'Patina'
    tagline = 'A Roman bronze as of two-faced Janus: worn copper relief on a verdigris field.'
    palette = [('#FFC08A', 'Copper highlight'), ('#F08445', 'Copper'), ('#C24E20', 'Copper shade'),
               ('#36C99C', 'Verdigris light'), ('#128A6B', 'Verdigris'), ('#0A5644', 'Verdigris deep'),
               ('#2E2370', 'Field (default)'), ('#07060D', 'Field (dark)')]
    R_COIN, R_FIELD = 380, 344

    def __init__(self):
        self.head = P.bifrons_d(k=0.8, top=236, neck='trunc')

    def defs(self, v):
        if v == 'tinted':
            cop = ('<linearGradient id="copper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/>'
                   '<stop offset=".45" stop-color="#d4d4d4"/><stop offset="1" stop-color="#8e8e8e"/></linearGradient>')
            verd = ('<radialGradient id="verd" cx=".42" cy=".36" r=".75"><stop offset="0" stop-color="#4a4a4a"/>'
                    '<stop offset=".7" stop-color="#2c2c2c"/><stop offset="1" stop-color="#1c1c1c"/></radialGradient>')
            bg = '<radialGradient id="bg" cx=".5" cy=".38" r=".85"><stop offset="0" stop-color="#121212"/><stop offset="1" stop-color="#000"/></radialGradient>'
            mott = '0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1.6 -0.62'
        else:
            cop = ('<linearGradient id="copper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffc08a"/>'
                   '<stop offset=".4" stop-color="#f08445"/><stop offset="1" stop-color="#c24e20"/></linearGradient>')
            verd = ('<radialGradient id="verd" cx=".42" cy=".36" r=".75"><stop offset="0" stop-color="#36c99c"/>'
                    '<stop offset=".7" stop-color="#128a6b"/><stop offset="1" stop-color="#0a5644"/></radialGradient>')
            if v == 'dark':
                bg = '<radialGradient id="bg" cx=".5" cy=".38" r=".85"><stop offset="0" stop-color="#15112a"/><stop offset="1" stop-color="#040308"/></radialGradient>'
            else:
                bg = '<radialGradient id="bg" cx=".5" cy=".38" r=".85"><stop offset="0" stop-color="#33277a"/><stop offset="1" stop-color="#110c2a"/></radialGradient>'
            mott = '0 0 0 0 0.8  0 0 0 0 1  0 0 0 0 0.88  0 0 0 1.6 -0.62'
        return (cop + verd + bg +
                '<filter id="emboss" x="-.1" y="-.1" width="1.2" height="1.2"><feGaussianBlur in="SourceAlpha" stdDeviation="4.5" result="b"/>'
                '<feSpecularLighting in="b" surfaceScale="8" specularConstant="1.1" specularExponent="28" lighting-color="#fff0dc" result="s"><feDistantLight azimuth="230" elevation="42"/></feSpecularLighting>'
                '<feComposite in="s" in2="SourceAlpha" operator="in" result="s2"/>'
                '<feDiffuseLighting in="b" surfaceScale="8" diffuseConstant="1" lighting-color="#fff" result="d"><feDistantLight azimuth="230" elevation="55"/></feDiffuseLighting>'
                '<feComposite in="SourceGraphic" in2="d" operator="arithmetic" k1="1" k2="0" k3="0" k4="0" result="lit"/>'
                '<feOffset in="SourceAlpha" dx="5" dy="8" result="o"/><feGaussianBlur in="o" stdDeviation="5" result="ob"/>'
                '<feComponentTransfer in="ob" result="sh"><feFuncA type="linear" slope=".6"/></feComponentTransfer>'
                '<feMerge><feMergeNode in="sh"/><feMergeNode in="lit"/><feMergeNode in="s2"/></feMerge></filter>'
                '<filter id="mottle" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency=".018" numOctaves="4" seed="11" result="n"/>'
                f'<feColorMatrix in="n" type="matrix" values="{mott}" result="m"/><feComposite in="m" in2="SourceGraphic" operator="in"/></filter>'
                '<filter id="coinshadow" x="-.2" y="-.2" width="1.4" height="1.4"><feGaussianBlur stdDeviation="18"/></filter>'
                f'<clipPath id="cc"><circle cx="512" cy="512" r="{self.R_FIELD}"/></clipPath>')

    def background(self, v):
        return ('<rect width="1024" height="1024" fill="url(#bg)"/>'
                f'<circle cx="520" cy="536" r="{self.R_COIN}" fill="#000" opacity=".5" filter="url(#coinshadow)"/>')

    def parts(self, v):
        return [('coin', f'<g filter="url(#emboss)"><circle cx="512" cy="512" r="{self.R_COIN}" fill="url(#copper)"/></g>'
                         f'<circle cx="512" cy="512" r="{self.R_FIELD}" fill="url(#verd)"/>'
                         f'<circle cx="512" cy="512" r="{self.R_FIELD}" fill="#fff" filter="url(#mottle)" opacity=".4"/>'),
                ('relief', f'<g clip-path="url(#cc)"><g filter="url(#emboss)"><path d="{self.head}" fill="url(#copper)"/></g></g>')]


# ---------------------------------------------------------------- Vesica
class Vesica:
    key = 'vesica'
    title = 'Vesica'
    tagline = 'Two single heads overlap into one Janus: their union, a violet vesica, is the merged feed.'
    palette = [('#FF9A5A', 'Ember light'), ('#EE3F1B', 'Ember (Reddit side)'), ('#46E8BC', 'Verdant light'),
               ('#00A179', 'Verdant (Lemmy side)'), ('#CFC2FF', 'Union light'), ('#5F42E6', 'Union (Janus violet)'),
               ('#F4F0FF', 'Ground (default)'), ('#120D30', 'Ground (dark)')]
    K, TOP, BULGE = 0.84, 196, 0.27

    def __init__(self):
        st, sg = P.right_half(k=self.K, top=self.TOP)
        self.bifrons = mirror_half(st, sg)
        top, bot = self.TOP, sg[-1][-1][1]
        H = bot - top
        W = H*self.BULGE/1.5*1.33
        self.lens = (f"M {CX} {fmt(top)} C {fmt(CX+W)} {fmt(top+H*.18)} {fmt(CX+W)} {fmt(top+H*.82)} {CX} {fmt(bot)} "
                     f"C {fmt(CX-W)} {fmt(top+H*.82)} {fmt(CX-W)} {fmt(top+H*.18)} {CX} {fmt(top)} Z")

    def defs(self, v):
        if v == 'tinted':
            w = '<linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a6a6a6"/><stop offset="1" stop-color="#6e6e6e"/></linearGradient>'
            c = '<linearGradient id="c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a6a6a6"/><stop offset="1" stop-color="#6e6e6e"/></linearGradient>'
            u = '<linearGradient id="u" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d6d6d6"/></linearGradient>'
            bg = '<radialGradient id="bg" cx=".5" cy=".3" r=".9"><stop offset="0" stop-color="#141414"/><stop offset="1" stop-color="#000"/></radialGradient>'
        else:
            w = '<linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9a5a"/><stop offset="1" stop-color="#ee3f1b"/></linearGradient>'
            c = '<linearGradient id="c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#46e8bc"/><stop offset="1" stop-color="#00a179"/></linearGradient>'
            u = ('<linearGradient id="u" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#cfc2ff"/>'
                 '<stop offset=".55" stop-color="#9580ff"/><stop offset="1" stop-color="#5f42e6"/></linearGradient>')
            if v == 'dark':
                bg = '<radialGradient id="bg" cx=".5" cy=".3" r=".9"><stop offset="0" stop-color="#2a2068"/><stop offset="1" stop-color="#0b0820"/></radialGradient>'
            else:
                bg = ('<radialGradient id="bg" cx=".5" cy=".3" r=".9"><stop offset="0" stop-color="#ffffff"/>'
                      '<stop offset=".6" stop-color="#f1ecfd"/><stop offset="1" stop-color="#dcd2f6"/></radialGradient>')
        return (w + c + u + bg +
                '<clipPath id="Lh"><rect width="512" height="1024"/></clipPath><clipPath id="Rh"><rect x="512" width="512" height="1024"/></clipPath>'
                f'<clipPath id="bc"><path d="{self.bifrons}"/></clipPath>')

    def background(self, v):
        return '<rect width="1024" height="1024" fill="url(#bg)"/>'

    def parts(self, v):
        return [('faces', f'<path d="{self.bifrons}" fill="url(#w)" clip-path="url(#Lh)"/>'
                          f'<path d="{self.bifrons}" fill="url(#c)" clip-path="url(#Rh)"/>'),
                ('union', f'<g clip-path="url(#bc)"><path d="{self.lens}" fill="url(#u)"/></g>')]


CONCEPTS = [Threshold(), Patina(), Vesica()]


def doc(defs, body, masked=False, gloss=False):
    clip = f'<clipPath id="sq"><path d="{SQ}"/></clipPath>' if masked else ''
    rim = ''
    if gloss:
        clip += ('<linearGradient id="rimlight" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".5"/>'
                 '<stop offset=".3" stop-color="#fff" stop-opacity="0"/><stop offset=".8" stop-color="#fff" stop-opacity="0"/>'
                 '<stop offset="1" stop-color="#fff" stop-opacity=".14"/></linearGradient>')
        rim = f'<path d="{SQ}" fill="none" stroke="url(#rimlight)" stroke-width="5"/>'
    g0 = '<g clip-path="url(#sq)">' if masked else '<g>'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">\n'
            f'<defs>{clip}{defs}</defs>\n{g0}\n{body}\n</g>{rim}\n</svg>\n')


def build(root):
    """Write layered + composite SVGs for every concept; return dict of paths."""
    out = {}
    for c in CONCEPTS:
        d = os.path.join(root, c.key)
        os.makedirs(os.path.join(d, 'layers'), exist_ok=True)
        os.makedirs('/tmp/janus-icon-work/prev', exist_ok=True)
        paths = {}
        for v in ['default', 'dark', 'tinted']:
            defs, bg, parts = c.defs(v), c.background(v), c.parts(v)
            body = bg + '\n' + '\n'.join(f'<g id="{n}">{b}</g>' for n, b in parts)
            p = os.path.join(d, f'icon-{v}.svg')
            open(p, 'w').write(doc(defs, body))
            paths[v] = p
            # masked preview (squircle + simulated glass rim) for sheets
            pp = f'/tmp/janus-icon-work/prev/{c.key}-{v}.svg'
            open(pp, 'w').write(doc(defs, body, masked=True, gloss=True))
            paths[v + '_preview'] = pp
            # layers
            suffix = '' if v == 'default' else f'-{v}'
            open(os.path.join(d, 'layers', f'background{suffix}.svg'), 'w').write(doc(defs, bg))
            open(os.path.join(d, 'layers', f'foreground{suffix}.svg'), 'w').write(
                doc(defs, '\n'.join(f'<g id="{n}">{b}</g>' for n, b in parts)))
            if v == 'default':
                for i, (n, b) in enumerate(parts, 1):
                    open(os.path.join(d, 'layers', f'foreground-{i}-{n}.svg'), 'w').write(doc(defs, b))
        out[c.key] = paths
    return out
