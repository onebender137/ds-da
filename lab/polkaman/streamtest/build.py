#!/usr/bin/env python3
"""Build the Polkaman stream-test cart: inline the clip (base64) and treechat-ordinal.js (pulled from a built 8-bit cart).
usage: build.py <source.html> <clip.mp3> <built cart that inlines treechat-ordinal.js> <out.html>"""
import base64, hashlib, re, sys
src, clip, lib_from, out = sys.argv[1:5]
s = open(src).read()
lib = [b for b in re.findall(r'<script>([\s\S]*?)</script>', open(lib_from).read()) if 'createTreechat' in b]
assert len(lib) == 1 and 'const { treechat' in lib[0]
assert s.count('/* CLIP_B64 */') == 1 and s.count('<script>/* TREECHAT_ORDINAL_JS */</script>') == 1
s = s.replace('/* CLIP_B64 */', base64.b64encode(open(clip, 'rb').read()).decode())
s = s.replace('<script>/* TREECHAT_ORDINAL_JS */</script>', '<script>' + lib[0] + '</script>')
open(out, 'w').write(s); b = s.encode()
print(f'{out}: {len(b)} bytes  sha256 {hashlib.sha256(b).hexdigest()}')
