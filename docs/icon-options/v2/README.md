# Janus app icon: v2 exploration

Three finalists, each with default, dark and tinted appearances, separable
layers for Icon Composer, 1024 px masters and a presentation sheet.

- **Overview:** [`comparison.png`](comparison.png). The finalists side by side, with the current icon for reference.
- **Per concept:** [`threshold/sheet.png`](threshold/sheet.png),
  [`patina/sheet.png`](patina/sheet.png), [`vesica/sheet.png`](vesica/sheet.png).
  Each sheet shows the large icon, its appearances, real-pixel sizes (180/120/87/58),
  light and dark home-screen mocks, the layer stack and the palette.

## Moodboard

Threshold light spilling from a doorway at dusk. Roman bronze *asses* struck with
the bifrons Janus, worn copper on the high points with verdigris in the recesses.
Marble busts lit by two coloured rim lights. Keyholes, round arches and eclipse
coronas. The *vesica piscis*, the shape two overlapping circles share. Liquid Glass
layering: a few flat, bold shapes stacked in depth, with no hairlines.

Two rules came out of the exploration:

1. **Duality through light and material, not logos.** Reddit orange and Lemmy green
   become warm and cool light, or copper and verdigris.
2. **Never separate orange and green with white.** Orange, white and green in
   vertical bands reads as the Irish tricolour. Every finalist puts violet (the
   app's accent) between them.

## The shared glyph

All three finalists use one hand-built classical bifrons profile
(`source/profiles.py`): a round crown, a convex forehead, a soft nasion dip, a
Greek nose line, a single combined lip, the chin and the throat. The lips are
deliberately one bump. Two-lip versions turned to pixel noise at 58 px, and the
nose and nasion carry the "face" read at small sizes. All joins are G1-continuous;
an early kink at the nasion was fixed. The right half is mirrored, so the glyph is
exactly symmetric.

## Finalists

### A. Threshold (recommended)

Janus, god of doorways, stands silhouetted in an arched doorway of light. Dusk
ember burns down one jamb, dawn green down the other, and they meet in violet at
the lintel. Light spills forward across the floor, and the figure's shadow splits
it into two rays. It is the most literal reading of the name and still a single,
simple silhouette.

| Role | Hex |
|---|---|
| Ember jamb (Reddit side) | `#FF4F1F` → `#FF8A5C` |
| Lintel light | `#CBB6FF` |
| Dawn jamb (Lemmy side) | `#5EE9C3` → `#00B386` |
| Wall (default / dark) | `#3A2C94` → `#140E38` / `#16112E` → `#050409` |
| Figure | `#211852` → `#0C0820` |

*Construction:* a round arch with half-width 262 and its apex at y=170, standing on
a sill at y=818. The bust is the bifrons glyph at 0.72 scale, with its base on the
sill. That leaves about 58 px between nose and jamb, and a 110 px halo above the
crown, so the head never feels cramped. The horizontal light gradient runs warm to
violet to cool, with a soft radial core. The bloom (36 px blur), the floor spill and
the cast shadow live in the background layer. **Layers:** background (wall, bloom,
spill, shadow), 1 · door, 2 · figure. **Tinted:** a white-to-grey doorway with the
figure as a true cut-out.

### B. Patina

The icon is a Roman bronze *as* of two-faced Janus, which is what the god actually
looked like on coins. The worn high points stay polished copper and the recessed
field has turned to verdigris. Orange and green arrive as a real material story
rather than as two logos. It is the warmest and most crafted of the three.

| Role | Hex |
|---|---|
| Copper | `#FFC08A` → `#F08445` → `#C24E20` |
| Verdigris | `#36C99C` → `#128A6B` → `#0A5644` |
| Field (default / dark) | `#33277A` → `#110C2A` / `#15112A` → `#040308` |

*Construction:* coin radius 380 with a recessed field of radius 344. The head is
the glyph at 0.8 scale with a classical coin-portrait neck truncation, so it never
touches the rim. The relief uses an SVG emboss (diffuse plus specular lighting,
light from the upper left, offset shadow). The field mottling is fractal-noise
turbulence. **Layers:** background (field and the coin's cast shadow), 1 · coin,
2 · relief. **Tinted:** a silver coin, which works well. **Caveat:** the emboss is
baked lighting. Under Liquid Glass it competes a little with the system's own
specular, and at 29 pt it reads as "an orange coin" more than as two faces.

### C. Vesica

Two single-headed profiles, one facing each way, overlap into one Janus. Each face
keeps its network's colour, and their overlap is the violet *vesica piscis*, the
classical symbol of union and also the shape of a lancet doorway. The story is that
Reddit and Lemmy merge into one feed in Janus violet. This is the flattest and most
system-native of the three.

| Role | Hex |
|---|---|
| Ember face (Reddit side) | `#FF9A5A` → `#EE3F1B` |
| Verdant face (Lemmy side) | `#46E8BC` → `#00A179` |
| Union (Janus violet) | `#CFC2FF` → `#9580FF` → `#5F42E6` |
| Ground (default / dark) | `#FFFFFF` → `#DCD2F6` / `#2A2068` → `#0B0820` |

*Construction:* the glyph at 0.84 scale. The lens is two mirrored cubics running
from crown to base, with a maximum half-width of about 27 % of the glyph height.
That keeps the warm and cool face regions wide enough not to become slivers at
small sizes; wider lenses read as an eye or a seed. **Layers:** background,
1 · faces, 2 · union. Set the union to a translucent glass layer in Icon Composer
for a true overlap. This is the only finalist with a light default ground, so its
light and dark appearances differ clearly. **Tinted:** grey faces with a white
union.

## Recommendation: A, Threshold

- **It has one idea, and it's the name.** Janus is the god of doorways, so a figure
  standing in a doorway needs no explanation. Neither of the other two has a story
  that is this tight.
- **It reads best small.** The coloured arch is a bold, high-contrast frame. At
  58 px and 40 px, the jambs, the halo and the two-nosed silhouette all survive,
  where Patina flattens into a coin and Vesica's faces get thin.
- **The colour is the most considered.** Orange and green never touch; they are
  linked through violet light. It keeps the current icon's dark-purple heritage and
  the app's accent while looking far richer.
- **It suits Liquid Glass.** Two flat foreground shapes over an atmospheric
  background is exactly the structure the system's glass treatment is built for.
  The mono version (a white doorway with a cut-out figure) is one of the cleanest
  tinted reads of the three.

Runner-up: **Vesica**, if you want a flatter, brighter, more logo-like mark. It is
the strongest on a light home screen.

## Files

```
v2/
  comparison.png                  overview of all three finalists plus the current icon
  <concept>/                      threshold | patina | vesica
    sheet.png                     presentation sheet
    icon-{default,dark,tinted}.svg / .png    full-bleed 1024 masters (iOS applies the mask)
    layers/
      background{,-dark,-tinted}.svg         background layer per appearance
      foreground{,-dark,-tinted}.svg         all glyph layers combined
      foreground-N-<part>.svg               individual Icon Composer layers (default)
      background.png, foreground-N-<part>.png   pre-rendered layers (Icon Composer
                                                does not support SVG blur/lighting filters)
  source/                         generator (Python, Inkscape, Pillow)
```

To regenerate everything, run `python3 docs/icon-options/v2/source/run.py [out_dir] "" threshold`.
It needs Inkscape at `/Applications/Inkscape.app` plus Pillow. The sheets in this
folder were also passed through `pngquant --quality=88-100`. The geometry is all in
`profiles.py` (the glyph) and `finals.py` (the concepts).

## Rejected along the way

Seven first-round concepts went through six render-and-critique rounds:

| Concept | Why it was dropped |
|---|---|
| Two Lights (rim-lit marble bust) | Its horizontal gradient read as the Irish tricolour. |
| Keyhole / Portal | Same tricolour problem, and the stem read as a body. |
| Gate (arch cut through the head) | The light slot read as a candle or thumb in front of the face. |
| Archhead (geometric arch with noses) | The noses read as arms, like a shrugging figure. |
| Venn / offset Merge | It read as two or three separate people, and the fringes fell under 2 px at 58 px. Vesica replaced it. |
| Eclipse (head in a light disc) | Very legible, but too close to a generic avatar placeholder and a sibling of Threshold. Its halo idea lives on in Threshold's arch. |
