"""Right-facing half-profile, relative coords: crown top-center at (0,0), y down.
Bifrons = this half mirrored about x=0."""

def face(neck='bust', lips=1, crown=1.0, dome='v2'):
    c = crown
    s = (0, 0)
    if dome == 'v2':
        g = [('C', (104, 0), (176, 64), (192, 142)), ('C', (198, 172), (213, 214), (214, 248))]
    else:
        g = [('C', (108*c, 0), (180*c, 50), (198, 136)), ('C', (206, 176), (214, 220), (214, 248))]
    g += [
        ('C', (214, 264), (205, 268), (205, 282)),       # soft nasion dip (vertical tangent)
        ('C', (205, 300), (258, 342), (284, 366)),       # nose bridge (Greek line)
        ('C', (294, 376), (284, 392), (264, 392)),       # tip -> columella
        ('C', (248, 392), (238, 396), (238, 406)),       # philtrum
    ]
    if lips == 1:
        g += [
            ('C', (238, 422), (250, 432), (246, 450)),   # lips as one soft bump
            ('C', (243, 466), (228, 470), (228, 480)),   # crease
        ]
    else:
        g += [('C', (236, 434), (230, 458), (228, 480))]
    g += [
        ('C', (228, 498), (248, 504), (244, 530)),       # chin
        ('C', (240, 556), (206, 566), (174, 568)),       # jaw
    ]
    if neck == 'bust':
        g += [
            ('C', (154, 570), (144, 584), (144, 608)),
            ('L', (144, 648)),
            ('C', (144, 686), (192, 700), (228, 716)),
            ('C', (246, 724), (250, 736), (250, 750)),
            ('L', (0, 750)),
        ]
    elif neck == 'trunc':
        g += [('C', (154, 570), (144, 584), (144, 608)), ('L', (144, 650)),
              ('C', (144, 664), (150, 672), (166, 676)), ('C', (110, 690), (50, 694), (0, 694))]
    elif neck == 'neck':
        g += [('C', (154, 570), (144, 584), (144, 608)), ('L', (144, 820)), ('L', (0, 820))]
    else:
        g += [('L', (0, 568))]
    return s, g

def bifrons_d(k=0.8, cx=512, top=212, **kw):
    from geom import xform, mirror_half
    st, sg = face(**kw)
    fn = lambda p: (cx + p[0]*k, top + p[1]*k)
    st2, sg2 = xform(sg, st, fn)
    return mirror_half(st2, sg2, cx)

def right_half(k=0.8, cx=512, top=212, **kw):
    from geom import xform
    st, sg = face(**kw)
    fn = lambda p: (cx + p[0]*k, top + p[1]*k)
    return xform(sg, st, fn)
