# Tile PNGs into one contact sheet: python tools/tests/sheet.py out.png cols a.png b.png ...
import sys
from PIL import Image
out, cols, files = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
ims = [Image.open(f).convert('RGB') for f in files]
w, h = ims[0].size
rows = (len(ims) + cols - 1) // cols
sheet = Image.new('RGB', (cols * w, rows * h))
for i, im in enumerate(ims): sheet.paste(im.resize((w, h)), ((i % cols) * w, (i // cols) * h))
m = int(sys.argv[0] and 2000)
if sheet.width > m: sheet = sheet.resize((m, sheet.height * m // sheet.width))
sheet.save(out)
