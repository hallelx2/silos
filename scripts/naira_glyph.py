"""Urbanist has no naira sign. This adds one, built from its own N and dash, so it follows every weight.
Run: python3 scripts/naira_glyph.py <Urbanist[wght].ttf> <out.woff2>   (needs fonttools and brotli)"""
import sys
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._g_l_y_f import Glyph, GlyphComponent
from fontTools.ttLib.tables.TupleVariation import TupleVariation

f = TTFont(sys.argv[1]); glyf = f["glyf"]; cmap = f.getBestCmap()
N, dash = cmap[ord("N")], cmap[ord("–")]
adv = f["hmtx"][N][0]; n, d = glyf[N], glyf[dash]
over = 22; h = d.yMax - d.yMin; sx = (adv - 2 * over) / (d.xMax - d.xMin); sy = 0.72
def part(name, x=0, y=0, sx=1, sy=1):
    c = GlyphComponent(); c.glyphName, c.x, c.y = name, round(x), round(y); c.flags = 0x0004 | 0x0400
    if (sx, sy) != (1, 1): c.transform = [[sx, 0], [0, sy]]
    return c
g = Glyph(); g.numberOfContours = -1
mid = n.yMax / 2; gap = n.yMax * 0.105
g.components = [part(N)] + [part(dash, over - d.xMin * sx, mid + s * gap - (d.yMin + h / 2) * sy, sx, sy) for s in (1, -1)]
name = "naira"
var = [TupleVariation(v.axes, [(0, 0)] * 3 + [c or (0, 0) for c in v.coordinates[-4:]]) for v in f["gvar"].variations[N]]
f.setGlyphOrder(f.getGlyphOrder() + [name])
glyf[name] = g; g.recalcBounds(glyf); f["hmtx"][name] = (adv, g.xMin); f["gvar"].variations[name] = var
if "HVAR" in f: del f["HVAR"]  # advances then come from gvar, which now covers the new glyph
for t in f["cmap"].tables:
    if t.isUnicode(): t.cmap[0x20A6] = name
f["maxp"].recalc(f); f.flavor = "woff2"; f.save(sys.argv[2])
print("tnum" in {r.FeatureTag for r in f["GSUB"].table.FeatureList.FeatureRecord}, adv, n.yMax)
