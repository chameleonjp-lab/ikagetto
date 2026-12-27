"""Build a local-only, exact Git snapshot of the candidate Ikagetto static paths."""
import hashlib
from contextlib import suppress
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

def read_blob_frame(stream, oid):
    header = stream.readline(128)
    match = re.fullmatch(rb'([0-9a-f]{40}) blob (0|[1-9][0-9]*)\n', header)
    if match is None or match[1] != oid:
        raise ValueError('unexpected Git batch blob header')
    size = int(match[2])
    data = stream.read(size)
    if len(data) != size or stream.read(1) != b'\n':
        raise ValueError('truncated or malformed Git batch blob')
    return data

class BlobBatch:
    def __init__(self, root):
        self.root = root
        self.process = None
        self.command = ['git', 'cat-file', '--batch']

    def __enter__(self):
        return self

    def read(self, oid):
        if not re.fullmatch(rb'[0-9a-f]{40}', oid):
            raise ValueError('unexpected Git blob ID')
        if self.process is None:
            self.process = subprocess.Popen(self.command, cwd=self.root,
                                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.process.stdin.write(oid + b'\n')
        self.process.stdin.flush()
        return read_blob_frame(self.process.stdout, oid)

    def __exit__(self, exc_type, exc, tb):
        child = self.process
        if child is None:
            return False
        try:
            if exc_type is not None:
                if child.poll() is None:
                    child.kill()
                return False
            child.stdin.close()
            if child.stdout.read(1):
                raise ValueError('unexpected trailing Git batch response')
            result = child.wait()
            if result:
                raise subprocess.CalledProcessError(result, self.command)
        finally:
            if child.poll() is None:
                child.kill()
            child.wait()
            with suppress(OSError):
                child.stdin.close()
            with suppress(OSError):
                child.stdout.close()
        return False

def snapshot(root, commit):
    if not re.fullmatch(r'[0-9a-f]{40}', commit) or git(root, 'rev-parse', 'HEAD').decode().strip() != commit:
        raise ValueError('expected exact checkout SHA')
    observed = {}
    tree = git(root, 'ls-tree', '-rz', commit, '--', *SCOPES)
    with BlobBatch(root) as batch:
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
            data = batch.read(oid)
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
