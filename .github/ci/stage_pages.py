"""Build a local-only, exact Git snapshot of the candidate Ikagetto static paths."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

ENTRY = {'.nojekyll', 'index.html', 'ranking.html', 'assets/ikagetto-share-v1.jpg',
         'src/main.js', 'src/ranking/page.js', 'src/ranking/page.css'}
SCOPES = ('.nojekyll', 'index.html', 'ranking.html', 'assets', 'src')

def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root)

def snapshot(root, commit):
    if not re.fullmatch(r'[0-9a-f]{40}', commit) or git(root, 'rev-parse', 'HEAD').decode().strip() != commit:
        raise ValueError('expected exact checkout SHA')
    observed = {}
    tree = git(root, 'ls-tree', '-rz', commit, '--', *SCOPES)
    for entry in filter(None, tree.split(b'\0')):
        meta, name = entry.split(b'\t', 1)
        mode, kind, oid = meta.split()
        key = name.decode('utf-8')
        path = Path(key)
        if (mode not in {b'100644', b'100755'} or kind != b'blob'
            or key in observed or any(s in {'.', '..'} for s in key.split('/'))
            or not (key in ENTRY or re.fullmatch(r'src/[A-Za-z0-9_./-]+\.(?:js|css)', key))):
            raise ValueError(f'unexpected Pages path or file type: {key}')
        checkout_path = root/path
        if any((root.joinpath(*path.parts[:i])).is_symlink() for i in range(1,len(path.parts)+1)):
            raise ValueError(f'symlink in checkout: {key}')
        data = git(root, 'cat-file', 'blob', oid.decode())
        if not checkout_path.is_file() or checkout_path.read_bytes() != data:
            raise ValueError(f'checkout differs from committed source: {key}')
        observed[key] = data
    if ENTRY - observed.keys():
        raise ValueError('missing required Pages file: ' + ', '.join(sorted(ENTRY - observed.keys())))
    return observed

def stage(root, commit, dest):
    files = snapshot(root, commit)
    if git(root, 'rev-parse', 'HEAD').decode().strip() != commit:
        raise ValueError('checkout SHA changed while reading')
    dest.mkdir(mode=0o700)
    for key, data in sorted(files.items()):
        out = dest/key
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open('xb') as f:
            f.write(data)
    checked = {p.relative_to(dest).as_posix():p.read_bytes() for p in dest.rglob('*') if p.is_file()}
    if checked != files:
        raise ValueError('materialized staging files differ')
    return {'commit':commit, 'files':{k:{'bytes':len(v),'sha256':hashlib.sha256(v).hexdigest()} for k,v in checked.items()}}

if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('usage: stage_pages.py CHECKOUT COMMIT EMPTY_DEST')
    _, root, commit, dest = sys.argv
    print(json.dumps(stage(Path(root).resolve(strict=True), commit, Path(dest).absolute()), sort_keys=True))
