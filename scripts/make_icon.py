"""Draw the app icon: three squishy balls."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

S = 1024
img = Image.new('RGB', (S, S), '#2a1240')
for x, y, r, color in ((350, 400, 235, '#ff4fa3'), (690, 440, 215, '#35c759'), (520, 690, 225, '#ffb01f')):
    shadow = Image.new('L', (S, S), 0)
    ImageDraw.Draw(shadow).ellipse((x - r, y - r + 30, x + r, y + r + 30), fill=110)
    img.paste('#12061f', mask=shadow.filter(ImageFilter.GaussianBlur(28)))
    ImageDraw.Draw(img).ellipse((x - r, y - r, x + r, y + r), fill=color)
    shine = Image.new('L', (S, S), 0)
    ImageDraw.Draw(shine).ellipse((x - r * .6, y - r * .7, x, y - r * .25), fill=150)
    img.paste('#ffffff', mask=shine.filter(ImageFilter.GaussianBlur(16)))
out = Path(__file__).resolve().parent.parent / 'public'
for size in (180, 512):
    img.resize((size, size), Image.LANCZOS).save(out / f'icon-{size}.png', optimize=True)
