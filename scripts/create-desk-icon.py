"""Rebuild Kiro Desk light/dark icons and a comparison sheet.

Requires Pillow. Run from any directory: python scripts/create-desk-icon.py
Light means the icon will appear on a light system surface; dark means dark.
"""
from io import BytesIO
from pathlib import Path
import shutil
import struct
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BRAND = ROOT / 'src' / 'renderer' / 'src' / 'assets' / 'brand'
OUTPUT = ROOT / 'resources' / 'icons'
WORK = ROOT.parent / 'icon-review'
SIZES = (16, 24, 32, 48, 64, 128, 256)
CANVAS = 1024


def render(ghost: Image.Image, font_path: Path, ink: str, outline: str, stroke: int, ghost_outline: str, eye_color: str) -> Image.Image:
    canvas = Image.new('RGBA', (CANVAS, CANVAS))
    # The signature overlaps the ghost's lower right, following the supplied design.
    ghost_layer = Image.new('RGBA', (CANVAS, CANVAS))
    ghost_layer.alpha_composite(ghost.resize((590, 590), Image.Resampling.LANCZOS), (85, 110))
    # Fill enclosed eye holes only in the silhouette mask, so the keyline runs
    # around the outside and never shrinks the eyes at small sizes.
    outside = ghost_layer.getchannel('A').point(lambda a: 255 if a >= 128 else 0)
    ImageDraw.floodfill(outside, (0, 0), 128)
    eyes = outside.point(lambda a: 255 if a == 0 else 0)
    solid = outside.point(lambda a: 0 if a == 128 else 255)
    ring = ImageChops.subtract(solid.filter(ImageFilter.MaxFilter(39)), solid)
    keyline = Image.new('RGBA', (CANVAS, CANVAS), ghost_outline)
    keyline.putalpha(ring)
    canvas.alpha_composite(keyline)
    canvas.alpha_composite(ghost_layer)
    # Give the eyes contrasting fills so they remain visible on either background.
    eye_layer = Image.new('RGBA', (CANVAS, CANVAS), eye_color)
    eye_layer.putalpha(eyes)
    canvas.alpha_composite(eye_layer)
    font = ImageFont.truetype(str(font_path), 300)
    ImageDraw.Draw(canvas).text((125, 380), 'Desk', font=font, fill=ink, stroke_width=stroke, stroke_fill=outline)
    return canvas



def normalize_composition(image: Image.Image) -> Image.Image:
    """Fit visible ink uniformly to 92% of the tight axis, with slight optical lowering."""
    alpha = image.getchannel('A')
    visual = alpha.point(lambda a: 255 if a > 32 else 0).getbbox()
    if visual is None:
        raise ValueError('Icon has no visible content')
    bounds = alpha.getbbox()
    if bounds is None:
        raise ValueError('Icon has no alpha content')
    left, top, right, bottom = visual
    scale = (CANVAS * 0.92) / max(right - left, bottom - top)
    artwork = image.crop(bounds)
    scaled = artwork.resize((round(artwork.width * scale), round(artwork.height * scale)), Image.Resampling.LANCZOS)
    # Center the perceptible bounds rather than the source canvas or glyph advance.
    visual_center_x = ((left + right) / 2 - bounds[0]) * scale
    visual_center_y = ((top + bottom) / 2 - bounds[1]) * scale
    x = round(CANVAS / 2 - visual_center_x)
    y = round(CANVAS * 0.52 - visual_center_y)
    result = Image.new('RGBA', (CANVAS, CANVAS))
    result.alpha_composite(scaled, (x, y))
    return result

def write_ico(path: Path, image: Image.Image) -> None:
    frames = []
    for size in SIZES:
        data = BytesIO()
        image.resize((size, size), Image.Resampling.LANCZOS).save(data, format='PNG')
        frames.append((size, data.getvalue()))
    offset = 6 + 16 * len(frames)
    entries = []
    for size, data in frames:
        dimension = 0 if size == 256 else size
        entries.append(struct.pack('<BBBBHHII', dimension, dimension, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    path.write_bytes(struct.pack('<HHH', 0, 1, len(frames)) + b''.join(entries) + b''.join(data for _, data in frames))


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    font_path = BRAND / 'HomemadeApple-Regular.ttf'
    images = {}
    for mode, color in [('light', '#6843aa'), ('dark', '#c6a6ff')]:
        ghost_name = 'kiro-ghost-black.png' if mode == 'light' else 'kiro-ghost-white.png'
        ghost = Image.open(BRAND / ghost_name).convert('RGBA')
        image = render(ghost, font_path, color, color if mode == 'light' else '#503574', 7 if mode == 'light' else 10, '#d9c6ff' if mode == 'light' else '#57388b', '#fff' if mode == 'light' else '#29262f')
        image = normalize_composition(image)
        images[mode] = image
        image.resize((512, 512), Image.Resampling.LANCZOS).save(OUTPUT / f'kiro-desk-icon-{mode}.png')
        image.resize((256, 256), Image.Resampling.LANCZOS).save(OUTPUT / f'kiro-desk-symbol-{mode}.png')
        write_ico(OUTPUT / f'kiro-desk-icon-{mode}.ico', image)

    # File-manager icons cannot follow an application theme. Use the black,
    # outlined version for static EXE/bundle resources; running surfaces adapt.
    for kind, extension in [('icon', 'ico'), ('icon', 'png'), ('symbol', 'png')]:
        shutil.copyfile(OUTPUT / f'kiro-desk-{kind}-light.{extension}', OUTPUT / f'kiro-desk-{kind}.{extension}')

    # Show both assets against both system/window backgrounds, including mixed modes.
    sheet = Image.new('RGB', (640, 380), '#fafafa')
    draw = ImageDraw.Draw(sheet)
    for row, mode in enumerate(('light', 'dark')):
        for col, (background, foreground, bg_name) in enumerate((('#fafafa', '#29262f', 'light'), ('#24232b', '#f2eff6', 'dark'))):
            x, y = col * 320, row * 190
            draw.rectangle((x, y, x + 319, y + 189), fill=background)
            draw.text((x + 12, y + 10), f'{mode} asset / {bg_name} background', fill=foreground)
            for sx, size in ((20, 32), (90, 48), (175, 64)):
                frame = images[mode].resize((size, size), Image.Resampling.LANCZOS)
                sheet.paste(frame, (x + sx, y + 42), frame)
                draw.text((x + sx, y + 130), str(size), fill=foreground)
    sheet.save(WORK / 'icon-comparison.png')
    print(f'Created light/dark PNG, symbol, ICO in {OUTPUT}; comparison: {WORK / "icon-comparison.png"}')


if __name__ == '__main__':
    main()
