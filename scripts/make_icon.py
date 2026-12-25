"""Render the 128x128 extension icon (run with Pillow installed)."""
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pathlib import Path

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
# Diagonal deep-navy to cobalt gradient.
grad = Image.new("RGBA", (S, S))
pix = grad.load()
for y in range(S):
    for x in range(S):
        t = (x * 0.45 + y * 0.55) / S
        t2 = min(1.0, max(0.0, (x + y) / (2 * S)))
        r = int(10 + 16 * t + 14 * t2)
        g = int(24 + 32 * t + 30 * t2)
        b = int(58 + 74 * t + 64 * t2)
        pix[x, y] = (r, g, b, 255)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle((34, 34, S - 34, S - 34), radius=210, fill=255)
img.paste(grad, (0, 0), mask)

# Soft glow behind the braces.
glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse((130, 120, 540, 530), fill=(56, 189, 248, 60))
gd.ellipse((470, 470, 900, 900), fill=(168, 85, 247, 52))
glow = glow.filter(ImageFilter.GaussianBlur(90))
img = Image.alpha_composite(img, Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

d = ImageDraw.Draw(img)
# Thin luminous outline.
d.rounded_rectangle((46, 46, S - 46, S - 46), radius=202, outline=(125, 211, 252, 120), width=9)

mono = "/System/Library/Fonts/Menlo.ttc"
font_brace = ImageFont.truetype(mono, 420, index=1)
font_member = ImageFont.truetype(mono, 106, index=1)
font_dot = ImageFont.truetype(mono, 138, index=1)

def centered_text(text, font, y, fill, dx=0):
    box = d.textbbox((0, 0), text, font=font)
    w = box[2] - box[0]
    h = box[3] - box[1]
    x = (S - w) // 2 - box[0] + dx
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).text((x, y - box[1] + 10), text, font=font, fill=(0, 0, 0, 110))
    shadow = shadow.filter(ImageFilter.GaussianBlur(10))
    img.alpha_composite(shadow)
    d.text((x, y - box[1]), text, font=font, fill=fill)

# Curly braces form the initializer frame.
centered_text("{", font_brace, 255, (191, 219, 254, 255), dx=-265)
centered_text("}", font_brace, 255, (191, 219, 254, 255), dx=265)

# A highlighted designated member: .x = 0
line1 = ".x = 0"
box = d.textbbox((0, 0), line1, font=font_member)
w1 = box[2] - box[0]
x1 = (S - w1) // 2
y1 = 385
# teal pill highlight under the member
d.rounded_rectangle((x1 - 42, y1 - 28, x1 + w1 + 42, y1 + 138), radius=38, fill=(14, 116, 144, 210), outline=(103, 232, 249, 220), width=6)
d.text((x1 - box[0], y1 - box[1]), line1, font=font_member, fill=(240, 253, 255, 255))

# Two more member rows beneath it: .y = 0, .z = 0 (compact, quieter).
for i, (text, y, color) in enumerate([(".y = 0", 577, (226, 232, 240, 245)), (".z = 0", 727, (203, 213, 225, 230))]):
    f = ImageFont.truetype(mono, 98, index=1)
    box = d.textbbox((0, 0), text, font=f)
    w = box[2] - box[0]
    xx = (S - w) // 2
    d.text((xx - box[0], y - box[1]), text, font=f, fill=color)
    # small cyan dot marker
    d.ellipse((xx - 58, y + 30, xx - 32, y + 56), fill=(103, 232, 249, 240))

img = img.resize((128, 128), Image.Resampling.LANCZOS)
out = Path(__file__).resolve().parent.parent / "media" / "icon.png"
out.parent.mkdir(parents=True, exist_ok=True)
img.save(out)
print(out)
