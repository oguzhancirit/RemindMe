"""Generate PWA / home-screen icons into public/icons (run: npm run icons)."""
from PIL import Image, ImageDraw

def make(size, path, pad_ratio=0.0):
    S = size * 4  # supersample
    img = Image.new("RGBA", (S, S))
    top, bot = (124, 92, 255), (255, 94, 135)
    px = img.load()
    for y in range(S):
        for x in range(S):
            t = (x + y) / (2 * S)
            px[x, y] = tuple(int(top[i] + (bot[i] - top[i]) * t) for i in range(3)) + (255,)
    d = ImageDraw.Draw(img)
    c = S / 2
    k = S * (1 - pad_ratio) / 512  # design on 512 grid
    def P(x, y): return (c + (x - 256) * k, c + (y - 256) * k)
    white = (255, 255, 255, 255)
    # bell body
    d.rounded_rectangle([P(156, 150), P(356, 350)], radius=100 * k, fill=white)
    d.rectangle([P(156, 250), P(356, 350)], fill=white)
    d.polygon([P(156, 330), P(356, 330), P(392, 372), P(120, 372)], fill=white)
    d.rounded_rectangle([P(110, 352), P(402, 384)], radius=16 * k, fill=white)
    # clapper + top knob
    d.ellipse([P(222, 384), P(290, 436)], fill=white)
    d.ellipse([P(238, 112), P(274, 148)], fill=white)
    img.resize((size, size), Image.LANCZOS).save(path)

make(192, "public/icons/icon-192.png")
make(512, "public/icons/icon-512.png")
make(512, "public/icons/maskable-512.png", pad_ratio=0.25)
make(180, "public/icons/apple-touch-icon.png")
make(64, "public/icons/favicon.png")
print("icons written")
