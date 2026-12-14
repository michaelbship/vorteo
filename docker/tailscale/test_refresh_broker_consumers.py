import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import refresh_broker_consumers as refresh


def _write(path, content, mode=0o700):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding='utf-8')
    path.chmod(mode)


def _populate_source(source_dir, version='v2'):
    for name in (
        'https_broker.py',
        'channel_identity.py',
        'host_config.py',
        'launch_agent.py',
        'https-preview.py',
        'uninstall-https-broker.py',
        'host-recovery.py',
    ):
        _write(source_dir / name, f'# {name} {version}\nVALUE = "{version}"\n', 0o700)
    for name in ('paseo-preview.mjs', 'preview-broker-client.mjs'):
        _write(source_dir / name, f'// {name} {version}\nexport const version = "{version}";\n', 0o700)
    _write(source_dir / 'AGENT-INSTRUCTIONS.md', f'# Instructions {version}\n', 0o644)


class RefreshBrokerConsumersTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name).resolve()
        self.source = self.base / 'release' / 'docker' / 'tailscale'
        self.source.mkdir(parents=True)
        _populate_source(self.source, 'v2')

    def tearDown(self):
        self.tmp.cleanup()

    def _make_native_broker(self):
        root = self.base / 'host' / 'preview-broker'
        root.mkdir(parents=True, mode=0o700)
        home = self.base / 'home'
        home.mkdir(parents=True, mode=0o700)
        _write(root / 'host-config.json', json.dumps({'runtime': 'native', 'deployment': str(root)}), 0o600)
        _write(root / 'https-broker-ledger.json', json.dumps({'version': 1, 'entries': {'a': 1}}), 0o600)
        for name in refresh.NATIVE_FILES:
            _write(root / name, f'# old {name}\n', 0o700)
        _write(home / '.config' / 'paseo-preview' / 'AGENTS.md', '# old instructions\n', 0o644)
        return root, home

    def _make_container_broker(self):
        root = self.base / 'container-deployment'
        root.mkdir(parents=True, mode=0o700)
        _write(root / 'host-config.json', json.dumps({'container': 'paseo', 'deployment': str(root)}), 0o600)
        _write(root / 'https-broker-ledger.json', json.dumps({'version': 1, 'entries': {'b': 2}}), 0o600)
        for name in (*refresh.CONTAINER_FILES, 'host-recovery.py'):
            _write(root / name, f'# old {name}\n', 0o700)
        data_home = root / 'data' / 'home'
        _write(data_home / '.local' / 'bin' / 'paseo-preview', '// old bin\n', 0o755)
        _write(data_home / '.local' / 'bin' / 'preview-broker-client.mjs', '// old client\n', 0o755)
        _write(data_home / '.config' / 'paseo-preview' / 'AGENTS.md', '# old dev instructions\n', 0o644)
        return root

    def test_refreshes_native_broker_preserves_config_and_is_idempotent(self):
        root, home = self._make_native_broker()
        config_before = (root / 'host-config.json').read_text()
        ledger_before = (root / 'https-broker-ledger.json').read_text()

        first = refresh.refresh_broker_consumers(self.source, root, home_dir=home)
        self.assertEqual(first['status'], 'updated')
        self.assertEqual(first['runtime'], 'native')
        self.assertIn('https_broker.py', first['updated'])
        self.assertIn('AGENTS.md', first['updated'])
        self.assertTrue(Path(first['backup']).is_dir())

        self.assertEqual((root / 'https_broker.py').read_text(), (self.source / 'https_broker.py').read_text())
        self.assertEqual(stat.S_IMODE((root / 'https_broker.py').lstat().st_mode), 0o700)
        self.assertEqual(
            (home / '.config' / 'paseo-preview' / 'AGENTS.md').read_text(),
            (self.source / 'AGENT-INSTRUCTIONS.md').read_text(),
        )
        self.assertEqual((root / 'host-config.json').read_text(), config_before)
        self.assertEqual((root / 'https-broker-ledger.json').read_text(), ledger_before)

        backups_before = sorted((root / 'backups').iterdir())
        second = refresh.refresh_broker_consumers(self.source, root, home_dir=home)
        self.assertEqual(second['status'], 'up-to-date')
        self.assertEqual(second['updated'], [])
        self.assertEqual(sorted((root / 'backups').iterdir()), backups_before)

    def test_refreshes_container_broker_recovery_and_persistent_home_helpers(self):
        root = self._make_container_broker()
        result = refresh.refresh_broker_consumers(self.source, root)
        self.assertEqual(result['status'], 'updated')
        self.assertEqual(result['runtime'], 'container')
        self.assertIn('https_broker.py', result['updated'])
        self.assertIn('host-recovery.py', result['updated'])
        self.assertIn('container-home/.local/bin/paseo-preview', result['updated'])
        self.assertIn('container-home/.local/bin/preview-broker-client.mjs', result['updated'])
        self.assertIn('container-home/.config/paseo-preview/AGENTS.md', result['updated'])

        self.assertEqual(
            (root / 'data' / 'home' / '.local' / 'bin' / 'paseo-preview').read_text(),
            (self.source / 'paseo-preview.mjs').read_text(),
        )
        self.assertEqual(
            stat.S_IMODE((root / 'data' / 'home' / '.local' / 'bin' / 'paseo-preview').lstat().st_mode),
            0o755,
        )

    def test_rejects_broken_python_source_before_touching_disk(self):
        root, home = self._make_native_broker()
        original = (root / 'https_broker.py').read_text()
        _write(self.source / 'https_broker.py', 'def broken(:\n', 0o700)

        with self.assertRaisesRegex(ValueError, 'syntax check'):
            refresh.refresh_broker_consumers(self.source, root, home_dir=home)
        self.assertEqual((root / 'https_broker.py').read_text(), original)

    def test_respects_broker_lock_contention(self):
        root, home = self._make_native_broker()
        lock_file = root / 'https-broker.lock'
        lock_file.touch(mode=0o600)
        fd = os.open(lock_file, os.O_RDWR)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(ValueError, 'lock busy'):
                refresh.refresh_broker_consumers(self.source, root, home_dir=home, lock_timeout=0.3)
        finally:
            os.close(fd)

    def test_rolls_back_all_files_when_midway_write_fails(self):
        root, home = self._make_native_broker()
        originals = {name: (root / name).read_text() for name in refresh.NATIVE_FILES}
        real_atomic_write = refresh._atomic_write
        calls = {'count': 0}

        def flaky_write(dest, data, mode):
            calls['count'] += 1
            if calls['count'] == 3:
                raise OSError('simulated disk full')
            return real_atomic_write(dest, data, mode)

        with mock.patch.object(refresh, '_atomic_write', side_effect=flaky_write):
            with self.assertRaisesRegex(ValueError, 'rolled back'):
                refresh.refresh_broker_consumers(self.source, root, home_dir=home)

        for name, expected in originals.items():
            self.assertEqual((root / name).read_text(), expected)

    def test_refuses_symlink_target_file(self):
        root, home = self._make_native_broker()
        decoy = self.base / 'decoy.py'
        _write(decoy, '# decoy\n', 0o600)
        (root / 'https_broker.py').unlink()
        (root / 'https_broker.py').symlink_to(decoy)

        with self.assertRaisesRegex(ValueError, 'non-regular'):
            refresh.refresh_broker_consumers(self.source, root, home_dir=home)
        self.assertEqual(decoy.read_text(), '# decoy\n')

    def test_isolated_cli_invocation_works(self):
        root, home = self._make_native_broker()
        script = Path(__file__).resolve().parent / 'refresh_broker_consumers.py'
        completed = subprocess.run(
            [
                sys.executable,
                '-I',
                '-B',
                str(script),
                '--source',
                str(self.source),
                '--root',
                str(root),
                '--home',
                str(home),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stdout + completed.stderr)
        payload = json.loads(completed.stdout)
        self.assertEqual(payload['status'], 'updated')


if __name__ == '__main__':
    unittest.main()
