"""Exercise the sing-box builder's cache and command boundaries without compiling a kernel."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('build_box', ROOT / 'native/cores/sing-box/build_box.py')
box = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(box)


class BuilderTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.cache = self.root / 'cache'
        self.caches = {'GOMODCACHE': str(self.root / 'go modules'), 'GOCACHE': str(self.root / 'host cache')}
        self.sdk = self.root / 'native sdk'
        (self.sdk / 'llvm/bin').mkdir(parents=True)
        (self.sdk / 'sysroot').mkdir()
        for tool in ('clang', 'llvm-readelf'):
            (self.sdk / 'llvm/bin' / tool).touch()
        self.adapter = self.root / 'adapter'
        self.adapter.mkdir()
        for name in (*box.FILES.values(), 'extra_test.go'):
            (self.adapter / name).write_text(name)
        self.calls = {}
        self.fail_step = None

    def invoke(self, name, *options):
        work = self.root / name
        self.calls.clear()
        argv = ['build_box.py', '--work-dir', str(work), '--box-source', str(self.root / 'upstream'),
                '--native-sdk', str(self.sdk), '--bootstrap-root', str(self.root / 'bootstrap'),
                '--go-source', str(self.root / 'go-source'), *options]
        with patch.object(sys, 'argv', argv), patch.dict(os.environ, {'PROXYPANE_CACHE_DIR': str(self.cache)}), \
                patch.object(subprocess, 'check_output', return_value=json.dumps(self.caches)) as query, \
                patch.object(box, 'ADAPTER', self.adapter), patch.object(box.subprocess, 'run', self.command), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.query = query
            box.main()
        return work

    def command(self, cmd, cwd, env, stdout, stderr):
        step = Path(stdout.name).stem
        self.calls[step] = cmd, env
        if step == self.fail_step:
            return subprocess.CompletedProcess(cmd, 1)
        if step.startswith('export-'):
            Path(cmd[-2].split('=', 1)[1]).write_text(cmd[-1])
        elif step == 'extract-box':
            target = Path(cmd[-1])
            (target / 'go.mod').write_text('module github.com/sagernet/sing-box\n')
            (target / 'go.sum').write_text('pinned')
        elif step == 'make':
            (cwd.parent / 'bin').mkdir()
            (cwd.parent / 'bin/go').write_bytes(b'toolchain')
        elif step == 'c-shared':
            output = Path(cmd[cmd.index('-o') + 1])
            output.write_bytes(b'library')
            output.with_suffix('.h').write_text('\n'.join(box.ABI))
        output = {
            'bootstrap-version': 'go version go1.27.4 host',
            'go-version': f'go version {box.toolchain.GO_VERSION} host',
            'targets': 'openharmony/arm64',
            'process-sources': 'searcher_stub.go',
            'elf-header': 'ELF64 AArch64 DYN',
            'dynamic': '(SONAME) [libppsingbox.so]',
            'build-info': f'GOOS=openharmony -tags={box.TAGS}',
        }.get(step, '')
        print(output, file=stdout)
        return subprocess.CompletedProcess(cmd, 0)

    def test_unix_cache_roots_and_override(self):
        with patch.dict(os.environ, {'HOME': str(self.root), 'XDG_CACHE_HOME': str(self.cache)}, clear=True):
            with patch.object(sys, 'platform', 'darwin'):
                self.assertEqual(box.toolchain.cache_root(), self.root / 'Library/Caches/ProxyPane')
            with patch.object(sys, 'platform', 'linux'):
                self.assertEqual(box.toolchain.cache_root(), self.cache / 'proxypane')
                os.environ['XDG_CACHE_HOME'] = 'relative'
                self.assertEqual(box.toolchain.cache_root(), self.root / '.cache/proxypane')
            os.environ['PROXYPANE_CACHE_DIR'] = str(self.cache)
            self.assertEqual(box.toolchain.cache_root(), self.cache)
            os.environ['PROXYPANE_CACHE_DIR'] = 'relative'
            with self.assertRaisesRegex(SystemExit, 'must be absolute'):
                box.toolchain.cache_root()

    def test_cache_lookup_uses_host_go_settings_before_isolating_the_build(self):
        settings = {'GOPATH': str(self.root / 'custom'), 'GOENV': str(self.root / 'settings')}
        with patch.dict(os.environ, settings):
            work = self.invoke('editor', '--prepare-dev', '--offline')
        command = self.query.call_args.args[0]
        self.assertEqual(command, [self.root / 'bootstrap/bin/go', 'env', '-json', 'GOMODCACHE', 'GOCACHE'])
        env = self.query.call_args.kwargs['env']
        for key, value in settings.items():
            self.assertEqual(env[key], value)
        self.assertEqual(env['GOROOT'], str(self.root / 'bootstrap'))
        self.assertEqual(env['GOTOOLCHAIN'], 'local')
        self.assertEqual(env['GOPROXY'], 'off')
        isolated = self.calls['dev-packages'][1]
        self.assertEqual(isolated['GOENV'], 'off')
        self.assertEqual(isolated['GOPATH'], str(work / 'gopath'))
        self.caches['GOCACHE'] = 'relative'
        with self.assertRaisesRegex(SystemExit, 'absolute'):
            self.invoke('invalid', '--plan')
        self.assertFalse(self.calls)

    def test_reuse_preserves_manifest_and_order_without_skipping_tests(self):
        first = self.invoke('first')
        self.assertIn('make', self.calls)
        command, env = self.calls['c-shared']
        self.assertEqual(command[-5:], [str(self.adapter / n) for n in
                                        ('main.go', 'session_owner.go', 'network_monitor.go', 'harmony_tun.go', 'routing.go')])
        self.assertEqual(env['GOWORK'], 'off')
        self.assertEqual(env['GOMODCACHE'], self.caches['GOMODCACHE'])
        self.assertTrue(Path(env['GOCACHE']).is_relative_to(self.cache / 'build'))
        for step in ('monitor-test', 'tun-test', 'routing-test'):
            for key, path in self.caches.items():
                self.assertEqual(self.calls[step][1][key], path)
        warm = self.invoke('second', '--offline')
        self.assertFalse({'make', 'export-go', 'download'} & self.calls.keys())
        self.assertTrue({'monitor-test', 'tun-test', 'routing-test', 'verify', 'apply-patches'} <= self.calls.keys())
        self.assertTrue(all(e['GOPROXY'] == 'off' for _, e in self.calls.values()))
        for key in ('GOCACHE', 'CC', 'GOROOT', 'GOMODCACHE'):
            self.assertEqual(env[key], self.calls['c-shared'][1][key])
        cold = self.invoke('cold', '--cold')
        self.query.assert_not_called()
        self.assertIn('make', self.calls)
        self.assertEqual(self.calls['c-shared'][1]['GOMODCACHE'], str(cold / 'gopath/pkg/mod'))
        self.assertEqual(self.calls['c-shared'][1]['GOCACHE'], str(cold / 'cache'))
        manifests = [json.loads((w / 'manifest.json').read_text()) for w in (first, warm, cold)]
        self.assertEqual(manifests[0], manifests[1])
        self.assertEqual(manifests[0], manifests[2])

    def test_plan_never_bootstraps_or_compiles_and_sdk_changes_invalidate_objects(self):
        with self.assertRaisesRegex(SystemExit, 'no cached'):
            self.invoke('empty', '--plan')
        self.assertNotIn('make', self.calls)
        self.invoke('seed')
        env = self.calls['c-shared'][1]
        (self.sdk / 'oh-uni-package.json').write_text('new SDK')
        work = self.invoke('plan', '--plan')
        command, new = self.calls['plan']
        self.assertEqual(command[1:3], ['build', '-n'])
        self.assertFalse({'make', 'download', 'c-shared', 'monitor-test', 'tun-test', 'routing-test'} & self.calls.keys())
        self.assertFalse((work / 'artifacts').exists())
        self.assertNotEqual(new['GOCACHE'], env['GOCACHE'])
        self.assertNotEqual(new['CC'], env['CC'])

    def test_bad_toolchain_and_module_cache_fail_closed(self):
        self.fail_step = 'make'
        with self.assertRaises(SystemExit):
            self.invoke('failed')
        self.assertFalse(list(self.cache.rglob('identity.json')))
        self.fail_step = 'verify'
        with self.assertRaises(SystemExit):
            self.invoke('bad-modules')
        self.assertNotIn('c-shared', self.calls)
        self.fail_step = None
        next(self.cache.rglob('bin/go')).write_bytes(b'changed')
        with self.assertRaisesRegex(SystemExit, 'invalid OHOS Go cache'):
            self.invoke('bad-toolchain', '--offline')
        self.assertNotIn('go-version', self.calls)

    def test_concurrent_toolchain_publication_rechecks_the_winner(self):
        rename = Path.rename

        def publish_first(stage, dest):
            shutil.copytree(stage, dest)
            if corrupt:
                (dest / 'go/bin/go').write_bytes(b'changed')
            return rename(stage, dest)

        with patch.object(Path, 'rename', publish_first):
            corrupt = False
            self.invoke('first')
            self.assertEqual(self.calls['go-version'][0][0], self.calls['c-shared'][0][0])
            corrupt = True
            self.cache = self.root / 'another-cache'
            with self.assertRaisesRegex(SystemExit, 'invalid OHOS Go cache'):
                self.invoke('second')
            self.assertNotIn('c-shared', self.calls)

    def test_editor_preparation_isolated_from_release(self):
        work = self.invoke('editor', '--prepare-dev', '--offline')
        self.assertNotIn('make', self.calls)
        self.assertNotIn('download', self.calls)
        self.assertNotIn('c-shared', self.calls)
        self.assertIn(f'-replace={box.MODULE}={work / "box"}', self.calls['dev-module'][0])
        self.assertEqual((self.adapter / 'go.sum').read_text(), 'pinned')
        self.assertIn(self.caches['GOMODCACHE'], (work / 'dev-env.sh').read_text())
        self.fail_step = 'dev-packages'
        (self.adapter / 'go.sum').write_text('previous')
        with self.assertRaises(SystemExit):
            self.invoke('incomplete', '--prepare-dev', '--offline')
        self.assertEqual((self.adapter / 'go.sum').read_text(), 'previous')
        self.fail_step = None
        (self.adapter / 'go.mod').write_text('module user')
        with self.assertRaisesRegex(SystemExit, 'non-generated'):
            self.invoke('overwrite', '--prepare-dev')
        self.assertEqual((self.adapter / 'go.mod').read_text(), 'module user')

    def test_work_cannot_claim_cache_paths_on_first_use(self):
        for name in ('cache', 'cache/toolchains', 'cache/editor-1', 'cache/BUILD/output',
                     'go modules', 'go modules/new', 'HOST CACHE/first', 'Adapter/work'):
            with self.subTest(name=name), self.assertRaises(SystemExit) as error:
                self.invoke(name, '--prepare-dev', '--offline')
            self.assertEqual(error.exception.code, 2)
            self.assertFalse(self.calls)
            self.assertFalse(self.cache.exists())
        self.assertTrue(self.invoke('build/dev/editor-1', '--prepare-dev', '--offline').is_dir())
        self.cache.mkdir()
        with self.assertRaises(SystemExit):
            self.invoke('CACHE/inside', '--prepare-dev', '--offline')
        self.assertFalse(self.calls)
        (self.root / 'alias').symlink_to(self.cache, target_is_directory=True)
        with self.assertRaises(SystemExit):
            self.invoke('alias/inside', '--cold')
        self.assertFalse(self.calls)

    def test_offline_exports_never_fetch_missing_git_objects(self):
        self.fail_step = 'export-box'
        for mode in [('--plan',), ('--offline',), ('--prepare-dev', '--offline')]:
            with self.subTest(mode=mode), self.assertRaises(SystemExit):
                self.invoke('missing' + mode[0], *mode)
            self.assertEqual(list(self.calls), ['export-box'])
            env = self.calls['export-box'][1]
            self.assertEqual(env['GIT_NO_LAZY_FETCH'], '1')
            self.assertEqual(env['GIT_ALLOW_PROTOCOL'], '')

    def test_editor_shell_overrides_inherited_proxy_exceptions(self):
        work = self.invoke('editor', '--prepare-dev', '--offline')
        root = self.root / 'bootstrap'
        for step in ('verify', 'dev-module', 'dev-packages'):
            cmd, env = self.calls[step]
            self.assertEqual(cmd[0], str(root / 'bin/go'))
            self.assertEqual(env['GOROOT'], str(root))
        output = subprocess.check_output(
            ['sh', '-c', '. "$1" && env', 'sh', str(work / 'dev-env.sh')], text=True,
            env={'GOPRIVATE': '*', 'GONOPROXY': '*', 'GOPROXY': 'direct', 'GOVCS': '*:all', 'GOSUMDB': 'example'})
        shell = dict(line.split('=', 1) for line in output.splitlines())
        for key, path in self.caches.items():
            self.assertEqual(shell[key], path)
        for key, value in {'GOPROXY': 'off', 'GOVCS': '*:off', 'GOSUMDB': 'off', 'GONOPROXY': 'none',
                           'GOTOOLCHAIN': 'local', 'GOENV': 'off', 'GOWORK': 'off'}.items():
            self.assertEqual(shell[key], value)
            self.assertEqual(self.calls['dev-packages'][1][key], value)

    def test_editor_rejects_directory_and_dangling_link(self):
        mod, sums = self.adapter / 'go.mod', self.adapter / 'go.sum'
        mod.write_text(box.GENERATED)
        sums.mkdir()
        with self.assertRaisesRegex(SystemExit, 'regular files'):
            self.invoke('directory', '--prepare-dev', '--offline')
        self.assertEqual(mod.read_text(), box.GENERATED)
        sums.rmdir()
        sums.symlink_to(self.root / 'missing')
        with self.assertRaisesRegex(SystemExit, 'regular files'):
            self.invoke('link', '--prepare-dev', '--offline')
        self.assertTrue(sums.is_symlink())
        self.assertFalse(sums.exists())

    def test_editor_stages_both_files_and_replaces_instead_of_truncating(self):
        mod, sums = self.adapter / 'go.mod', self.adapter / 'go.sum'
        mod.write_text(box.GENERATED + 'old')
        sums.write_text('previous')
        original = Path.write_bytes

        def fail_staging(path, data):
            if path.name == 'go.mod' and path.parent.parent == self.adapter:
                raise OSError('disk full')
            return original(path, data)

        with patch.object(Path, 'write_bytes', fail_staging), self.assertRaisesRegex(OSError, 'disk full'):
            self.invoke('incomplete', '--prepare-dev', '--offline')
        self.assertEqual(mod.read_text(), box.GENERATED + 'old')
        self.assertEqual(sums.read_text(), 'previous')
        self.assertFalse(list(self.adapter.glob('.dev-*')))
        with mod.open() as old_mod, sums.open() as old_sum:
            self.invoke('ready', '--prepare-dev', '--offline')
            self.assertEqual(old_mod.read(), box.GENERATED + 'old')
            self.assertEqual(old_sum.read(), 'previous')
        self.assertTrue(mod.read_text().startswith(box.GENERATED))
        self.assertNotIn('old', mod.read_text())
        self.assertEqual(sums.read_text(), 'pinned')

    def test_unlisted_production_file_is_rejected_before_build(self):
        (self.adapter / 'new.go').touch()
        with self.assertRaisesRegex(SystemExit, 'new.go'):
            self.invoke('extra')
        self.assertFalse(self.calls)
