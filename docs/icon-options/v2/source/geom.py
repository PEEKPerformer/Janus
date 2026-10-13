"""Geometry helpers for Janus icon exploration."""
import math

def fmt(v):
    s = f"{v:.2f}".rstrip('0').rstrip('.')
    return s if s != '-0' else '0'

def mirror_half(start, segs, cx=512):
    """segs: list of ('C', c1, c2, p) / ('L', p) for right half from top-center down to bottom-center.
    Returns full closed path d (right half then mirrored left half back up)."""
    pts = [start]
    d = [f"M {fmt(start[0])} {fmt(start[1])}"]
    for s in segs:
        if s[0] == 'C':
            _, c1, c2, p = s
            d.append(f"C {fmt(c1[0])} {fmt(c1[1])} {fmt(c2[0])} {fmt(c2[1])} {fmt(p[0])} {fmt(p[1])}")
        else:
            p = s[1]
            d.append(f"L {fmt(p[0])} {fmt(p[1])}")
        pts.append(p)
    # mirrored, reversed
    m = lambda q: (2*cx - q[0], q[1])
    for i in range(len(segs)-1, -1, -1):
        s = segs[i]
        prev = pts[i]
        if s[0] == 'C':
            _, c1, c2, p = s
            a, b, e = m(c2), m(c1), m(prev)
            d.append(f"C {fmt(a[0])} {fmt(a[1])} {fmt(b[0])} {fmt(b[1])} {fmt(e[0])} {fmt(e[1])}")
        else:
            e = m(prev)
            d.append(f"L {fmt(e[0])} {fmt(e[1])}")
    d.append("Z")
    return " ".join(d)

def half_path(start, segs, close_to=None):
    d = [f"M {fmt(start[0])} {fmt(start[1])}"]
    for s in segs:
        if s[0] == 'C':
            _, c1, c2, p = s
            d.append(f"C {fmt(c1[0])} {fmt(c1[1])} {fmt(c2[0])} {fmt(c2[1])} {fmt(p[0])} {fmt(p[1])}")
        else:
            d.append(f"L {fmt(s[1][0])} {fmt(s[1][1])}")
    if close_to:
        d.append(f"L {fmt(close_to[0])} {fmt(close_to[1])}")
    d.append("Z")
    return " ".join(d)

def mirror_segs(start, segs, cx=512):
    """Return (start, segs) of the left half traced from bottom-center back up to top-center
    (mirror of right half, reversed) as absolute segments."""
    pts = [start] + [s[-1] for s in segs]
    m = lambda q: (2*cx - q[0], q[1])
    out = []
    for i in range(len(segs)-1, -1, -1):
        s = segs[i]
        if s[0] == 'C':
            out.append(('C', m(s[2]), m(s[1]), m(pts[i])))
        else:
            out.append(('L', m(pts[i])))
    return m(pts[-1]), out

def xform(segs, start, fn):
    s2 = []
    for s in segs:
        if s[0] == 'C':
            s2.append(('C', fn(s[1]), fn(s[2]), fn(s[3])))
        else:
            s2.append(('L', fn(s[1])))
    return fn(start), s2

def squircle(cx=512, cy=512, r=512, n=5.0, steps=720):
    """Superellipse approximating Apple's continuous-corner icon mask."""
    pts = []
    for i in range(steps):
        t = 2*math.pi*i/steps
        c, s = math.cos(t), math.sin(t)
        x = cx + r*math.copysign(abs(c)**(2/n), c)
        y = cy + r*math.copysign(abs(s)**(2/n), s)
        pts.append(f"{x:.2f},{y:.2f}")
    return "M " + " L ".join(pts) + " Z"

def ios_squircle(x=0, y=0, size=1024, r=None):
    """Apple continuous-corner rounded rect (PaintCode-derived iOS 7+ icon shape)."""
    r = r if r is not None else size * 0.2237
    w = h = size
    X, Y, M, N = x, y, x + w, y + h
    P = []
    a = lambda *v: P.append(" ".join(t if isinstance(t, str) else fmt(t) for t in v))
    a('M', X + 1.52866483*r, Y)
    a('L', M - 1.52866471*r, Y)
    a('C', M - 1.08849323*r, Y, M - 0.86840689*r, Y, M - 0.66993427*r, Y + 0.06549600*r)
    a('L', M - 0.63149399*r, Y + 0.07491100*r)
    a('C', M - 0.37282392*r, Y + 0.16905899*r, M - 0.16905899*r, Y + 0.37282392*r, M - 0.07491100*r, Y + 0.63149399*r)
    a('L', M - 0.06549600*r, Y + 0.66993427*r)
    a('C', M, Y + 0.86840689*r, M, Y + 1.08849323*r, M, Y + 1.52866471*r)
    a('L', M, N - 1.52866483*r)
    a('C', M, N - 1.08849323*r, M, N - 0.86840689*r, M - 0.06549600*r, N - 0.66993427*r)
    a('L', M - 0.07491100*r, N - 0.63149399*r)
    a('C', M - 0.16905899*r, N - 0.37282392*r, M - 0.37282392*r, N - 0.16905899*r, M - 0.63149399*r, N - 0.07491100*r)
    a('L', M - 0.66993427*r, N - 0.06549600*r)
    a('C', M - 0.86840689*r, N, M - 1.08849323*r, N, M - 1.52866483*r, N)
    a('L', X + 1.52866483*r, N)
    a('C', X + 1.08849323*r, N, X + 0.86840689*r, N, X + 0.66993427*r, N - 0.06549600*r)
    a('L', X + 0.63149399*r, N - 0.07491100*r)
    a('C', X + 0.37282392*r, N - 0.16905899*r, X + 0.16905899*r, N - 0.37282392*r, X + 0.07491100*r, N - 0.63149399*r)
    a('L', X + 0.06549600*r, N - 0.66993427*r)
    a('C', X, N - 0.86840689*r, X, N - 1.08849323*r, X, N - 1.52866483*r)
    a('L', X, Y + 1.52866483*r)
    a('C', X, Y + 1.08849323*r, X, Y + 0.86840689*r, X + 0.06549600*r, Y + 0.66993427*r)
    a('L', X + 0.07491100*r, Y + 0.63149399*r)
    a('C', X + 0.16905899*r, Y + 0.37282392*r, X + 0.37282392*r, Y + 0.16905899*r, X + 0.63149399*r, Y + 0.07491100*r)
    a('L', X + 0.66993427*r, Y + 0.06549600*r)
    a('C', X + 0.86840689*r, Y, X + 1.08849323*r, Y, X + 1.52866483*r, Y)
    a('Z')
    return " ".join(P)
