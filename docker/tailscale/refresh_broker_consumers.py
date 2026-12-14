#!/usr/bin/env python3
"""Refresh installed preview broker consumer files in place under broker_lock.

Preserves host-config.json, https-broker-ledger.json, https-broker.lock, tailnet
policy pins and channel identities. Validates all Python source files before
acquiring the lock and restores backed-up files if any replacement fails.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import time

NATIVE_FILES = (
    'https_broker.py',
    'channel_identity.py',
    'host_config.py',
    'launch_agent.py',
    'https-preview.py',
    'uninstall-https-broker.py',
    'paseo-preview.mjs',
    'preview-broker-client.mjs',
)

CONTAINER_FILES = (
    'https_broker.py',
    'channel_identity.py',
    'host_config.py',
    'launch_agent.py',
    'https-preview.py',
    'uninstall-https-broker.py',
)

CONTAINER_OPTIONAL_FILES = ('host-recovery.py',)

CONTAINER_HOME_BIN_FILES = (
    ('paseo-preview.mjs', 'paseo-preview'),
    ('preview-broker-client.mjs', 'preview-broker-client.mjs'),
)


def _load_channel_identity():
    module_path = Path(__file__).resolve().parent / 'channel_identity.py'
    spec = importlib.util.spec_from_file_location('_vorteo_channel_identity', module_path)
    if spec is None or spec.loader is None:
        raise ValueError(f'Unable to load channel_identity from {module_path}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


channel_identity = _load_channel_identity()


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _read_regular_if_exists(path):
    """Read an existing regular file without following symlinks, or return None if absent."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        raise ValueError(f'Unsafe non-regular target file: {path}')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        opened = os.fstat(fd)
        if not stat.S_ISREG(opened.st_mode) or opened.st_ino != info.st_ino:
            raise ValueError(f'Target file changed during read: {path}')
        chunks = []
        while True:
            part = os.read(fd, 65536)
            if not part:
                break
            chunks.append(part)
        return b''.join(chunks)
    finally:
        os.close(fd)


def _assert_safe_dir_chain(base, relative_parts):
    """Ensure base and each existing child directory are real, non-symlink directories."""
    current = base
    for part in ('', *relative_parts):
        if part:
            current = current / part
        info = current.lstat()
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f'Unsafe directory in target path: {current}')


def _compile_python_sources(source_dir, names):
    loaded = {}
    for name in names:
        path = source_dir / name
        data = _read_regular_if_exists(path)
        if data is None:
            raise ValueError(f'Missing source file: {path}')
        if name.endswith('.py'):
            try:
                compile(data.decode('utf-8'), str(path), 'exec')
            except (UnicodeDecodeError, SyntaxError) as error:
                raise ValueError(f'Source file failed syntax check ({name}): {error}') from None
        loaded[name] = data
    return loaded


def _planned_targets(root, config, source_dir, home_dir):
    """Return list of (label, source_name, destination_path, mode) tuples to refresh."""
    runtime = 'native' if config.get('runtime') == 'native' else 'container'
    targets = []
    if runtime == 'native':
        for name in NATIVE_FILES:
            targets.append((name, name, root / name, 0o700))
        if home_dir is not None:
            config_dir = home_dir / '.config' / 'paseo-preview'
            if config_dir.exists() and not config_dir.is_symlink():
                _assert_safe_dir_chain(home_dir, ('.config', 'paseo-preview'))
                targets.append((
                    'AGENTS.md',
                    'AGENT-INSTRUCTIONS.md',
                    config_dir / 'AGENTS.md',
                    0o644,
                ))
        return runtime, targets

    for name in CONTAINER_FILES:
        targets.append((name, name, root / name, 0o700))
    for name in CONTAINER_OPTIONAL_FILES:
        candidate = root / name
        if candidate.exists() or candidate.is_symlink():
            targets.append((name, name, candidate, 0o700))

    container_home = root / 'data' / 'home'
    if container_home.exists() and not container_home.is_symlink():
        _assert_safe_dir_chain(root, ('data', 'home'))
        bin_dir = container_home / '.local' / 'bin'
        if bin_dir.exists() and not bin_dir.is_symlink():
            _assert_safe_dir_chain(container_home, ('.local', 'bin'))
            for source_name, dest_name in CONTAINER_HOME_BIN_FILES:
                dest = bin_dir / dest_name
                if dest.exists() or dest.is_symlink():
                    targets.append((f'container-home/.local/bin/{dest_name}', source_name, dest, 0o755))
        config_dir = container_home / '.config' / 'paseo-preview'
        if config_dir.exists() and not config_dir.is_symlink():
            _assert_safe_dir_chain(container_home, ('.config', 'paseo-preview'))
            dest = config_dir / 'AGENTS.md'
            if dest.exists() or dest.is_symlink():
                targets.append(('container-home/.config/paseo-preview/AGENTS.md', 'AGENT-INSTRUCTIONS.md', dest, 0o644))
    return runtime, targets


def _acquire_broker_lock(root, timeout_seconds):
    deadline = time.monotonic() + max(0.0, timeout_seconds)
    while True:
        ctx = channel_identity.broker_lock(root, create=True)
        try:
            check = ctx.__enter__()
            return ctx, check
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise ValueError('Preview broker lock busy; timed out waiting to refresh consumers') from None
            time.sleep(0.2)


def _atomic_write(dest, data, mode):
    temp = dest.parent / f'.{dest.name}.upgrade.{os.getpid()}.{time.time_ns()}'
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        view = memoryview(data)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
        os.fchmod(fd, mode)
        os.fsync(fd)
    except Exception:
        os.close(fd)
        temp.unlink(missing_ok=True)
        raise
    os.close(fd)
    try:
        os.replace(temp, dest)
    except Exception:
        temp.unlink(missing_ok=True)
        raise


def refresh_broker_consumers(source_dir, root_dir, home_dir=None, lock_timeout=25.0):
    source = Path(source_dir).resolve()
    root = Path(os.path.normpath(str(Path(root_dir).absolute())))
    home = Path(os.path.normpath(str(Path(home_dir).absolute()))) if home_dir else None

    with channel_identity.physical_directory(root):
        raw_config, _ = channel_identity.read_file(root / 'host-config.json', protected=True)
        config = json.loads(raw_config.decode('utf-8'))
        if not isinstance(config, dict):
            raise ValueError('Broker host-config.json must be a JSON object')

        runtime, targets = _planned_targets(root, config, source, home)
        source_names = sorted({source_name for _, source_name, _, _ in targets})
        loaded = _compile_python_sources(source, source_names)

        pending = []
        for label, source_name, dest, mode in targets:
            existing = _read_regular_if_exists(dest)
            candidate = loaded[source_name]
            if existing is None or _sha256(existing) != _sha256(candidate):
                pending.append((label, source_name, dest, mode, existing))

        if not pending:
            return {
                'status': 'up-to-date',
                'root': str(root),
                'runtime': runtime,
                'updated': [],
            }

        ctx, check = _acquire_broker_lock(root, lock_timeout)
        try:
            check()
            # Re-evaluate inside the lock so a concurrent update never races.
            to_apply = []
            for label, source_name, dest, mode, _ in pending:
                existing = _read_regular_if_exists(dest)
                candidate = loaded[source_name]
                if existing is None or _sha256(existing) != _sha256(candidate):
                    to_apply.append((label, dest, candidate, mode, existing))

            if not to_apply:
                return {
                    'status': 'up-to-date',
                    'root': str(root),
                    'runtime': runtime,
                    'updated': [],
                }

            backup = root / 'backups' / f'upgrade-{time.time_ns()}'
            backup.mkdir(parents=True, mode=0o700)
            applied = []
            try:
                for index, (label, dest, candidate, mode, existing) in enumerate(to_apply):
                    backup_file = None
                    if existing is not None:
                        backup_file = backup / f'{index:02d}-{dest.name}'
                        shutil.copy2(dest, backup_file)
                    _atomic_write(dest, candidate, mode)
                    applied.append((dest, backup_file, existing is not None))
            except Exception as error:
                for dest, backup_file, existed in reversed(applied):
                    try:
                        if existed and backup_file is not None:
                            data = backup_file.read_bytes()
                            mode = stat.S_IMODE(backup_file.lstat().st_mode)
                            _atomic_write(dest, data, mode)
                        elif not existed:
                            dest.unlink(missing_ok=True)
                    except Exception:
                        pass
                raise ValueError(f'Failed to replace preview broker consumers (rolled back): {error}') from None

            check()
            return {
                'status': 'updated',
                'root': str(root),
                'runtime': runtime,
                'updated': [label for label, _, _, _, _ in to_apply],
                'backup': str(backup),
            }
        finally:
            ctx.__exit__(None, None, None)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Refresh installed preview broker consumers under broker_lock.')
    parser.add_argument('--source', required=True, help='Path to release docker/tailscale directory')
    parser.add_argument('--root', required=True, help='Path to installed preview broker deployment directory')
    parser.add_argument('--home', default=None, help='Host user home directory (for native AGENTS.md refresh)')
    parser.add_argument('--lock-timeout', type=float, default=25.0, help='Seconds to wait for broker_lock')
    args = parser.parse_args(argv)
    try:
        result = refresh_broker_consumers(
            source_dir=args.source,
            root_dir=args.root,
            home_dir=args.home,
            lock_timeout=args.lock_timeout,
        )
    except (ValueError, OSError, json.JSONDecodeError) as error:
        print(json.dumps({'status': 'failed', 'root': args.root, 'error': str(error)}))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
