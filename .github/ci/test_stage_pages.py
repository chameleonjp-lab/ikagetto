import hashlib
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('stage_pages',Path(__file__).with_name('stage_pages.py'))
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
OID=b'a'*40

def git(root,*args):
    return subprocess.check_output(['git',*args],cwd=root,stderr=subprocess.DEVNULL)

def prepare(root, missing=None, count=46):
    git(root,'init','-q','--template=')
    payload={}
    for idx,key in enumerate(sorted(module.ENTRY)+[f'src/fixture{i:02}.js' for i in range(count-len(module.ENTRY))]):
        if key==missing: continue
        p=root/key
        p.parent.mkdir(parents=True,exist_ok=True)
        data=b'' if idx==0 else bytes([0,10,255,idx%256])*3
        p.write_bytes(data);payload[key]=data
    git(root,'add','--all')
    git(root,'-c','user.name=Anonymous','-c','user.email=anonymous@example.invalid','-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null','commit','-qm','anonymous fixture')
    return git(root,'rev-parse','HEAD').decode().strip(),payload

class StageBatchTests(unittest.TestCase):
    def setUp(self):
        self.env=patch.dict(os.environ,{'GIT_CONFIG_GLOBAL':os.devnull,'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_SYSTEM':os.devnull})
        self.env.start();self.addCleanup(self.env.stop)
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)/'checkout';self.root.mkdir()
        self.dest=Path(self.temp.name)/'out'

    def test_anonymous_46_file_stage_uses_four_git_children(self):
        commit,payload=prepare(self.root)
        calls=[];real=subprocess.Popen
        def tracked(args,*a,**kw):
            if isinstance(args,list) and args and args[0]=='git': calls.append(tuple(args[1:]))
            return real(args,*a,**kw)
        with patch.object(module.subprocess,'Popen',side_effect=tracked):
            receipt=module.stage(self.root,commit,self.dest)
        self.assertEqual(receipt['commit'],commit)
        self.assertEqual(receipt['files'],{k:{'bytes':len(v),'sha256':hashlib.sha256(v).hexdigest()} for k,v in payload.items()})
        self.assertEqual({p.relative_to(self.dest).as_posix():p.read_bytes() for p in self.dest.rglob('*') if p.is_file()},payload)
        self.assertEqual(len(calls),4)
        self.assertIn(('cat-file','--batch'),calls)

    def test_blob_frames_binary_and_empty(self):
        data=b'\0\n\xff\x01'
        self.assertEqual(module.read_blob_frame(io.BytesIO(OID+b' blob 4\n'+data+b'\n'),OID),data)
        self.assertEqual(module.read_blob_frame(io.BytesIO(OID+b' blob 0\n\n'),OID),b'')

    def test_blob_frames_reject_invalid_headers_and_truncation(self):
        cases=[b'b'*40+b' blob 0\n\n',OID+b' tree 1\na\n',OID+b' missing\n',
               OID+b' blob -1\n',OID+b' blob 01\na\n',OID+b' blob 1',OID+b' blob 3\na\n',
               OID+b' blob 1\naX',OID+b' blob 4\n',OID+b' blob '+b'9'*200+b'\n']
        for frame in cases:
            with self.subTest(frame=frame),self.assertRaises(ValueError):
                module.read_blob_frame(io.BytesIO(frame),OID)

    def test_batch_exit_rejects_extra_frame_or_nonzero(self):
        class Child:
            def __init__(self, tail, result):
                self.stdin=io.BytesIO()
                self.stdout=io.BytesIO(OID+b' blob 1\nx\n'+tail)
                self.result=result;self.status=None
            def poll(self): return self.status
            def wait(self):
                if self.status is None:self.status=self.result
                return self.status
            def kill(self):self.status=-9
        for tail,result,error in [(b'extra',0,ValueError),(b'',3,subprocess.CalledProcessError)]:
            with self.subTest(tail=tail,result=result):
                child=Child(tail,result)
                with patch.object(module.subprocess,'Popen',return_value=child):
                    with self.assertRaises(error):
                        with module.BlobBatch(self.root) as batch:
                            self.assertEqual(batch.read(OID),b'x')
                self.assertTrue(child.stdin.closed)
                self.assertTrue(child.stdout.closed)

    def test_bad_frame_kills_live_child_and_preserves_original_error(self):
        class Child:
            def __init__(self):
                self.stdin=io.BytesIO()
                self.stdout=io.BytesIO(b'malformed\n')
                self.status=None;self.kills=0;self.waits=0
            def poll(self):return self.status
            def kill(self):self.kills+=1;self.status=-9
            def wait(self):self.waits+=1;return self.status
        child=Child()
        with patch.object(module.subprocess,'Popen',return_value=child):
            with self.assertRaisesRegex(ValueError,'unexpected Git batch blob header'):
                with module.BlobBatch(self.root) as batch:
                    batch.read(OID)
        self.assertEqual(child.kills,1)
        self.assertGreaterEqual(child.waits,1)
        self.assertTrue(child.stdin.closed)
        self.assertTrue(child.stdout.closed)

    def test_lazy_empty_batch_and_invalid_oid_never_spawn(self):
        with patch.object(module.subprocess,'Popen') as spawn:
            with module.BlobBatch(self.root):
                pass
            with self.assertRaisesRegex(ValueError,'unexpected Git blob ID'):
                with module.BlobBatch(self.root) as batch:
                    batch.read(b'invalid')
            spawn.assert_not_called()

    def test_checkout_mutation_stops_before_output(self):
        commit,_=prepare(self.root)
        (self.root/'src/fixture00.js').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'checkout differs'):
            module.stage(self.root,commit,self.dest)
        self.assertFalse(self.dest.exists())

    def test_required_missing_stops_before_output(self):
        commit,_=prepare(self.root,missing='index.html')
        with self.assertRaisesRegex(ValueError,'missing required'):
            module.stage(self.root,commit,self.dest)
        self.assertFalse(self.dest.exists())

    def test_wrong_commit_stops_before_output(self):
        prepare(self.root)
        with self.assertRaisesRegex(ValueError,'expected exact checkout'):
            module.stage(self.root,'0'*40,self.dest)
        self.assertFalse(self.dest.exists())

    def test_existing_destination_is_not_overwritten(self):
        commit,_=prepare(self.root)
        self.dest.mkdir();marker=self.dest/'keep';marker.write_bytes(b'keep')
        with self.assertRaises(FileExistsError):module.stage(self.root,commit,self.dest)
        self.assertEqual(marker.read_bytes(),b'keep')

if __name__=='__main__':unittest.main()
