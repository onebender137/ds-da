#!/usr/bin/env python3
"""Build the Polkaman Treechat cart: one self-contained HTML.
Inlines the fonts (woff2), the chart (compact JSON), the band cut-outs (webp) as data URIs and treechat-ordinal.js 1.0.0.
The song is NOT inlined: the cart fetches it from its 1Sat ordinal at load (see SONG in index.html).
usage: build.py [out.html]   (run from anywhere; paths are relative to this file)"""
import base64, hashlib, json, os, sys
here = os.path.dirname(os.path.abspath(__file__)); up = os.path.dirname(here)
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, 'polkaman.html')
s = open(os.path.join(here, 'index.html')).read()
b64 = lambda p: base64.b64encode(open(p, 'rb').read()).decode()
fonts = ''.join(
    "@font-face{font-family:'%s';font-style:normal;font-weight:%s;font-display:swap;src:url(data:font/woff2;base64,%s) format('woff2')}"
    % (fam, w, b64(os.path.join(here, 'fonts', f)))
    for fam, w, f in [('Lilita One', '400', 'LilitaOne-latin.woff2'), ('Nunito', '600 800', 'Nunito-latin.woff2')])
chart = json.dumps(json.load(open(os.path.join(up, 'chart.json'))), separators=(',', ':'))
band = {}
tc = open(os.path.join(here, 'vendor', 'treechat-ordinal.js')).read()
assert 'const { treechat' in tc and '</script' not in tc
for f in sorted(os.listdir(os.path.join(up, 'band'))):
    if f.endswith('.webp'): band[f[:-5]] = 'data:image/webp;base64,' + b64(os.path.join(up, 'band', f))
for marker, val in [('/* FONTS */', fonts), ('/* CHART_JSON */', chart), ('/* BAND_IMG */{}', json.dumps(band, separators=(',', ':'))), ('/* TREECHAT_ORDINAL_JS */', tc)]:
    assert s.count(marker) == 1, marker
    s = s.replace(marker, val)
assert '</script' not in chart
open(out, 'w').write(s); b = s.encode()
print(f'{out}: {len(b):,} bytes  sha256 {hashlib.sha256(b).hexdigest()}')
