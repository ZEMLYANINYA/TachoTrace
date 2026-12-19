"""Inline stylesheets/scripts from index.html into bundle.html and pin them with CSP sha256 hashes.
Several <link rel="stylesheet"> files are concatenated (in document order) into ONE <style> so the CSP needs a single style hash.
Scripts are inlined in document order, wherever they stand (a <script src> in <head> is how boot.js avoids a theme flash).
With exactly one stylesheet and the original script layout the output is byte-identical to the 0.3 bundler."""
import base64, hashlib, re, sys
from pathlib import Path
d = Path(sys.argv[1])
idx = (d / 'index.html').read_text(encoding='utf-8')
h = lambda s: "'sha256-" + base64.b64encode(hashlib.sha256(s.encode('utf-8')).digest()).decode() + "'"
link_re = re.compile(r'<link rel="stylesheet" href="([^"]+)">')
links = link_re.findall(idx)
assert links, 'index.html has no stylesheet link'
css = '\n'.join((d / l).read_text(encoding='utf-8') for l in links)
out, first = idx, True
for l in links:
    tag = f'<link rel="stylesheet" href="{l}">'
    out = out.replace(tag, ('<style>' + css + '</style>') if first else '', 1)
    first = False
scripts = re.findall(r'<script src="([^"]+)"></script>', idx)
bodies = []
for s in scripts:
    b = (d / s).read_text(encoding='utf-8'); bodies.append(b)
    out = out.replace(f'<script src="{s}"></script>', '<script>' + b + '</script>')
csp = ("default-src 'none'; script-src " + ' '.join(h(b) for b in bodies) + "; style-src " + h(css) +
       "; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'")
out, n = re.subn(r'<meta http-equiv="Content-Security-Policy" content="[^"]*">',
                 f'<meta http-equiv="Content-Security-Policy" content="{csp}">', out)
assert n == 1 and '<script src' not in out and '<link rel="stylesheet"' not in out
(d / 'bundle.html').write_text(out, encoding='utf-8')
print('bundle.html:', len(out), 'bytes,', len(bodies), 'scripts,', len(links), 'stylesheets')
