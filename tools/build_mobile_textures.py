"""Half-size copies of the big texture atlases for phones and tablets: textures/mobile/<same name>.

A phone loads these instead of the full sheets (js/atlas.js, js/device.js). The full set is over
500 MB once uploaded to the GPU, more than iOS lets a tab keep, so the page was killed and reloaded;
at half size it is a quarter of that, and quicker to download and decode too.

UVs are fractions of the sheet, so nothing else changes: the game still lays cells out by the
full sheet's pixel sizes (ATLASES[k].w/h), which stay as they are.

Run it again whenever an atlas is rebuilt:  python3 tools/build_mobile_textures.py
"""
import os
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SRC = os.path.join(ROOT, 'textures')
OUT = os.path.join(SRC, 'mobile')

# Every atlas the city, its kits, trees, cars, billboards and ceilings are cut from
SHEETS = [
    'city-facade.jpg', 'city-surface.jpg', 'city-ground.jpg', 'city-panels.jpg', 'city-roads.jpg', 'city-structs.webp',
    'city-kits.jpg', 'city-stores.jpg', 'city-roofs.jpg', 'trees.jpg', 'cars.webp', 'billboards.jpg',
    'ceiling.jpg', 'ceiling-glow.jpg',
]
SCALE = 0.5


def main():
    os.makedirs(OUT, exist_ok=True)
    for name in SHEETS:
        im = Image.open(os.path.join(SRC, name))
        w, h = im.size
        small = im.resize((max(1, round(w * SCALE)), max(1, round(h * SCALE))), Image.LANCZOS)
        dst = os.path.join(OUT, name)
        if name.endswith('.webp'):
            small.save(dst, 'WEBP', quality=86, method=6)
        else:
            small.convert('RGB').save(dst, 'JPEG', quality=88, optimize=True, progressive=False)
        print(f'{name}: {w}x{h} -> {small.size[0]}x{small.size[1]}, {os.path.getsize(dst) // 1024} KB')


if __name__ == '__main__':
    main()
