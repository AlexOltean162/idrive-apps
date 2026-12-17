# SPDX-License-Identifier: GPL-3.0-or-later
import sys
from PIL import Image, ImageDraw

# 140x140 tile icon, glyph centred with ~24px transparent padding, drawn 4x
# then downscaled. Glyph: a windscreen's outline with a readout line in it
# (a speed rail, and a short bar beside it), for readouts on the HUD.
out = sys.argv[1]
S = 4
N = 140 * S
img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
col = (235, 238, 242, 255)
w = 9 * S
# the windscreen: wider at the bottom
top, bottom = 34 * S, 106 * S
d.line([(36 * S, top), (104 * S, top), (116 * S, bottom), (24 * S, bottom), (36 * S, top)], fill=col, width=w, joint="curve")
# the readouts: a rail, a big digit block and a small one
d.rounded_rectangle([44 * S, 64 * S, 96 * S, 68 * S], radius=2 * S, fill=col)
d.rounded_rectangle([48 * S, 74 * S, 66 * S, 92 * S], radius=3 * S, fill=col)
d.rounded_rectangle([72 * S, 78 * S, 92 * S, 84 * S], radius=2 * S, fill=col)
img = img.resize((140, 140), Image.LANCZOS)
img.save(out)
