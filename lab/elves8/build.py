#!/usr/bin/env python3
"""Build Machine Elves 8's two mint files from the source + treechat-ordinal.js.

usage: build.py <source.html> <treechat-ordinal.js or a built file that already inlines it> <outdir>
Writes <outdir>/elves8.html (BUILD='') and <outdir>/elves8-TEST.html (BUILD='TEST'),
then prints size + sha256 of each. The library goes over the /* TREECHAT_ORDINAL_JS */ marker,
in its own <script> BEFORE the game's script. (Same recipe as lab/tappycat8/build.py.)
"""
import hashlib, re, sys
src, lib_from, outdir = sys.argv[1:4]
s = open(src).read()
marker = '<script>/* TREECHAT_ORDINAL_JS */</script>'
assert s.count(marker) == 1, 'source must contain the library marker exactly once'
assert '__elves8' in s and "/[?&]dev\\b/" in s, 'dev hooks must stay behind ?dev'
lib = open(lib_from).read()
if '</script>' in lib:   # pull the inlined library out of a previous build (raw lib has no </script>; its comment does contain <script>)
    m = [b for b in re.findall(r'<script>([\s\S]*?)</script>', lib) if 'createTreechat' in b]
    assert len(m) == 1, 'could not find exactly one inlined treechat-ordinal.js'
    lib = m[0]
assert 'const { treechat' in lib and '</script>' not in lib
built = s.replace(marker, '<script>' + lib + '</script>')
assert "var BUILD = '';" in built
for name, label in (('elves8.html', ''), ('elves8-TEST.html', 'TEST')):
    out = built.replace("var BUILD = '';", "var BUILD = '%s';" % label, 1)
    open(f'{outdir}/{name}', 'w').write(out)
    b = out.encode()
    print(f'{name:18} {len(b):6} bytes  sha256 {hashlib.sha256(b).hexdigest()}')
