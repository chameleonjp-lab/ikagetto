"""Prepare and verify a TAR from the exact validated static snapshot, locally."""
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile

from stage_pages import ENTRY

def sha(data):
    return hashlib.sha256(data).hexdigest()

def package(stage, evidence, out):
    doc = json.loads(evidence.read_text(encoding='utf-8'))
    commit = doc['commit']
    expected = doc['files']
    if not re.fullmatch(r'[0-9a-f]{40}', commit) or not ENTRY <= expected.keys():
        raise ValueError('invalid staged evidence or missing entry')
    paths = {}
    for p in stage.rglob('*'):
        if p.is_symlink() or not (p.is_file() or p.is_dir()):
            raise ValueError(f'unsupported staged file type: {p}')
        if p.is_file():
            rel = p.relative_to(stage).as_posix()
            if rel not in ENTRY and not re.fullmatch(r'src/[A-Za-z0-9_./-]+\.(?:js|css)', rel):
                raise ValueError(f'unexpected staged file: {rel}')
            paths[rel] = p.read_bytes()
    metadata = {k:{'bytes':len(b),'sha256':sha(b)} for k,b in paths.items()}
    if metadata != expected:
        raise ValueError('staged bytes or set changed after validation')
    payload = io.BytesIO()
    dirs = {'.'}
    for key in paths:
        dirs.update(p.as_posix() for p in Path(key).parents)
    with tarfile.open(fileobj=payload, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        for folder in sorted(dirs):
            info = tarfile.TarInfo('.' if folder == '.' else './'+folder)
            info.type = tarfile.DIRTYPE
            info.mode = 0o755
            tar.addfile(info)
        for key,data in sorted(paths.items()):
            info=tarfile.TarInfo('./'+key)
            info.size=len(data)
            info.mode=0o644
            tar.addfile(info,io.BytesIO(data))
    archive = payload.getvalue()
    reread = {}
    seen_dirs = set()
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:') as tar:
        for member in tar:
            key = member.name.removeprefix('./')
            if member.type == tarfile.DIRTYPE:
                if key not in dirs or key in seen_dirs:
                    raise ValueError('unexpected archive directory')
                seen_dirs.add(key)
                continue
            if member.type != tarfile.REGTYPE or key not in paths or key in reread or member.name != './'+key:
                raise ValueError('unexpected archive member')
            reread[key] = tar.extractfile(member).read()
    if seen_dirs != dirs or reread != paths:
        raise ValueError('archive and staged contents do not match')
    with out.open('xb') as file:
        file.write(archive)
    if out.read_bytes() != archive:
        raise ValueError('archive stored bytes differ')
    return {'commit':commit,'tarSha256':sha(archive),'files':metadata}

if __name__ == '__main__':
    if len(sys.argv)!=4:
        raise SystemExit('usage: package_pages.py STAGE FILE_EVIDENCE_JSON OUTPUT_TAR')
    print(json.dumps(package(*map(Path,sys.argv[1:])),sort_keys=True))
