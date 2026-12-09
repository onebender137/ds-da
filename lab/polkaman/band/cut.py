# Key a magenta-background band photo into puppet pieces: body + head (head overlaps the body so a bobble never shows a gap).
# usage: cut.py <raw.png> <name> <cut_y_frac> <head_x0_frac> <head_x1_frac> [height_px]
import sys, numpy as np
from PIL import Image
# usage: cut.py <raw.png> <name> cut=<y frac at the collar> hx=<x0>,<x1> [jaw=<y frac>] [nx=<x0>,<x1>] [h=<px>]
# head = everything above `cut` between hx; below `jaw` it narrows to nx (the neck), so nothing beside the neck comes along
raw, name = sys.argv[1], sys.argv[2]; kv = dict(x.split('=') for x in sys.argv[3:])
cut_f = float(kv['cut']); hx0, hx1 = map(float, kv['hx'].split(','))
jaw_f = float(kv.get('jaw', cut_f)); nx0, nx1 = map(float, kv.get('nx', kv['hx']).split(','))
OUT_H = int(kv.get('h', 360))
a = np.asarray(Image.open(raw).convert('RGB')).astype(np.float32)
R, G, B = a[..., 0], a[..., 1], a[..., 2]
m = np.minimum(R, B) - G                                  # magenta-ness: ~245 on the backdrop, <= 0 on the band
alpha = np.clip((175 - m) / 110, 0, 1)                    # soft edge between 65 and 175
# despill: pull leftover magenta out of the edge pixels
ex = np.clip(np.minimum(R, B) - G, 0, None)
a[..., 0] -= ex * 0.9; a[..., 2] -= ex * 0.9
# drop specks: keep only the big connected figure
from scipy import ndimage
lab, n = ndimage.label(alpha > 0.5); sizes = ndimage.sum(np.ones_like(alpha), lab, range(1, n + 1))
keep = lab == (1 + int(np.argmax(sizes))); keep = ndimage.binary_dilation(keep, iterations=3)
alpha *= keep
ys, xs = np.where(alpha > 0.05); y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
rgba = np.dstack([np.clip(a, 0, 255), alpha * 255]).astype(np.uint8)[y0:y1, x0:x1]
H, W = rgba.shape[:2]
cut = int(cut_f * a.shape[0]) - y0; hx0p, hx1p = int(hx0 * a.shape[1]) - x0, int(hx1 * a.shape[1]) - x0
overlap = int(H * 0.035)
jaw = int(jaw_f * a.shape[0]) - y0; nx0p, nx1p = int(nx0 * a.shape[1]) - x0, int(nx1 * a.shape[1]) - x0
sel = np.zeros((H, W), bool); sel[:jaw, max(0, hx0p):hx1p] = True; sel[jaw:cut, max(0, nx0p):nx1p] = True
head = rgba.copy(); head[~sel] = 0
hide = sel.copy(); hide[max(0, cut - overlap):] = False             # body keeps the lowest band of the head region (neck), hidden under the head
hide = ndimage.binary_erosion(hide, iterations=max(3, int(H * 0.008)))   # body keeps a ring under every head edge: no hairline seam after resizing
body = rgba.copy(); body[hide] = 0
# feather the head's bottom edge so the seam blends
fe = int(H * 0.012)
for i in range(fe): head[cut - fe + i, :, 3] = (head[cut - fe + i, :, 3] * (1 - i / fe)).astype(np.uint8)
s = OUT_H / H
def save(arr, fn):
    im = Image.fromarray(arr, 'RGBA').resize((max(1, round(W * s)), OUT_H), Image.LANCZOS); im.save(fn, 'WEBP', quality=82, method=6); return im
save(body, f'{name}_body.webp'); save(head, f'{name}_head.webp')
# rig numbers the game needs: size, the head's pivot (neck) as fractions of the piece
hy = np.where(head[..., 3] > 10)[0]
print(f'{name}: {W}x{H} -> {round(W*s)}x{OUT_H}  neck pivot y={cut/H:.3f} x={(nx0p+nx1p)/2/W:.3f}  head top={hy.min()/H:.3f}')
# a preview: figure on a dark stage colour, head lifted to show the overlap works
prev = Image.new('RGBA', (round(W * s) * 2 + 20, OUT_H + 20), (40, 20, 10, 255))
b1 = Image.open(f'{name}_body.webp'); h1 = Image.open(f'{name}_head.webp')
prev.alpha_composite(b1, (10, 10)); prev.alpha_composite(h1, (10, 10))
prev.alpha_composite(b1, (round(W * s) + 10, 10)); prev.alpha_composite(h1.rotate(-6, center=(int((nx0p+nx1p)/2*s), int(cut*s))), (round(W * s) + 10, 10 - int(OUT_H * 0.025)))
prev.convert('RGB').save(f'{name}_preview.png')
