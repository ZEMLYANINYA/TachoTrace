"""Inline style/scripts from index.html into bundle.html and pin them with CSP sha256 hashes.
Verified to reproduce the original 0.3 bundle.html byte-for-byte."""
import base64, hashlib, re, sys
from pathlib import Path
d = Path(sys.argv[1])
idx = (d / 'index.html').read_text(encoding='utf-8')
h = lambda s: "'sha256-" + base64.b64encode(hashlib.sha256(s.encode('utf-8')).digest()).decode() + "'"
css = (d / 'style.css').read_text(encoding='utf-8')
out = idx.replace('<link rel="stylesheet" href="style.css">', '<style>' + css + '</style>')
scripts = re.findall(r'<script src="([^"]+)"></script>', idx)
bodies = []
for s in scripts:
    b = (d / s).read_text(encoding='utf-8'); bodies.append(b)
    out = out.replace(f'<script src="{s}"></script>', '<script>' + b + '</script>')
csp = ("default-src 'none'; script-src " + ' '.join(h(b) for b in bodies) + "; style-src " + h(css) +
       "; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'")
out, n = re.subn(r'<meta http-equiv="Content-Security-Policy" content="[^"]*">',
                 f'<meta http-equiv="Content-Security-Policy" content="{csp}">', out)
assert n == 1 and '<script src' not in out and 'href="style.css"' not in out
(d / 'bundle.html').write_text(out, encoding='utf-8')
print('bundle.html:', len(out), 'bytes,', len(bodies), 'scripts')
