#!/usr/bin/env python3
"""Refresh installed native preview broker consumer files in place under broker_lock.

Preserves host-config.json, https-broker-ledger.json, https-broker.lock, tailnet
policy pins and channel identities. Validates all Python source files and verifies
the candidate host_config.load() accepts the installed host-config.json before
acquiring the lock. Backs up every target file before replacing any file, handles
BaseException and SIGTERM with rollback, and reports incomplete rollback honestly.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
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

VERSION_MARKER = '.vorteo-consumer-version.json'
CALENDAR_VERSION_RE = re.compile(r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')


class _RefreshTerminated(BaseException):
    """Raised on SIGTERM during file replacement so rollback runs before exit."""


def _load_module_from_path(module_name, module_path):
    spec = importlib.util.spec_from_file_location(module_name, module_path)
    if spec is None or spec.loader is None:
        raise ValueError(f'Unable to load {module_name} from {module_path}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


channel_identity = _load_module_from_path(
    '_vorteo_channel_identity',
    Path(__file__).resolve().parent / 'channel_identity.py',
)


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _parse_version_tuple(value):
    if not isinstance(value, str):
        return None
    match = CALENDAR_VERSION_RE.match(value.strip())
    if not match:
        return None
    return tuple(int(part) for part in match.groups())


def _is_downgrade(installed_version, candidate_version):
    installed_tuple = _parse_version_tuple(installed_version)
    candidate_tuple = _parse_version_tuple(candidate_version)
    if installed_tuple is None or candidate_tuple is None:
        return False
    return candidate_tuple < installed_tuple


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


def _is_safe_dir_chain(base, relative_parts):
    """Return True iff base and each child directory exist as real, non-symlink directories."""
    current = base
    for part in ('', *relative_parts):
        if part:
            current = current / part
        try:
            info = current.lstat()
        except FileNotFoundError:
            return False
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            return False
    return True


def _ensure_safe_backups_dir(root):
    """Ensure <root>/backups is a private non-symlink directory owned by the current user."""
    backups = root / 'backups'
    try:
        info = backups.lstat()
    except FileNotFoundError:
        backups.mkdir(mode=0o700)
        os.chmod(backups, 0o700)
        info = backups.lstat()
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
        raise ValueError(f'Unsafe backups directory: {backups}')
    if info.st_uid != os.getuid():
        raise ValueError(f'Unprotected backups directory owned by another user: {backups}')
    if info.st_mode & 0o077:
        os.chmod(backups, 0o700)
    return backups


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


def _validate_candidate_host_config(source_dir, config_path):
    """Verify the candidate host_config.load() accepts the installed host-config.json."""
    candidate_ci = _load_module_from_path(
        '_vorteo_candidate_channel_identity',
        source_dir / 'channel_identity.py',
    )
    previous_ci = sys.modules.get('channel_identity')
    sys.modules['channel_identity'] = candidate_ci
    try:
        candidate_hc = _load_module_from_path(
            '_vorteo_candidate_host_config',
            source_dir / 'host_config.py',
        )
        load_fn = getattr(candidate_hc, 'load', None)
        if callable(load_fn):
            load_fn(config_path, protected=True)
    except Exception as error:
        raise ValueError(f'Candidate host_config.load rejected installed host-config.json: {error}') from None
    finally:
        if previous_ci is None:
            sys.modules.pop('channel_identity', None)
        else:
            sys.modules['channel_identity'] = previous_ci


def _planned_native_targets(root, home_dir):
    """Return (targets, skipped_labels) for native broker scripts and optional AGENTS.md."""
    targets = [(name, name, root / name, 0o700) for name in NATIVE_FILES]
    skipped = []
    if home_dir is not None:
        config_dir = home_dir / '.config' / 'paseo-preview'
        if _is_safe_dir_chain(home_dir, ('.config', 'paseo-preview')):
            agents_dest = config_dir / 'AGENTS.md'
            try:
                info = agents_dest.lstat()
                if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
                    skipped.append('AGENTS.md')
                else:
                    targets.append(('AGENTS.md', 'AGENT-INSTRUCTIONS.md', agents_dest, 0o644))
            except FileNotFoundError:
                targets.append(('AGENTS.md', 'AGENT-INSTRUCTIONS.md', agents_dest, 0o644))
        elif (home_dir / '.config').exists() or (home_dir / '.config').is_symlink():
            skipped.append('AGENTS.md')
    return targets, skipped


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
    except BaseException:
        os.close(fd)
        temp.unlink(missing_ok=True)
        raise
    os.close(fd)
    try:
        os.replace(temp, dest)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise


def _read_installed_version(root):
    marker = root / VERSION_MARKER
    raw = _read_regular_if_exists(marker)
    if raw is None:
        return None
    try:
        parsed = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return parsed.get('version') if isinstance(parsed, dict) else None


def _rollback_applied(applied):
    errors = []
    for label, dest, backup_file, existed in reversed(applied):
        try:
            if existed and backup_file is not None:
                data = backup_file.read_bytes()
                mode = stat.S_IMODE(backup_file.lstat().st_mode)
                _atomic_write(dest, data, mode)
            elif not existed:
                dest.unlink(missing_ok=True)
        except BaseException as rollback_error:
            errors.append(f'{label}: {rollback_error}')
    return errors


def refresh_broker_consumers(
    source_dir,
    root_dir,
    home_dir=None,
    lock_timeout=25.0,
    release_version=None,
):
    source = Path(source_dir).resolve()
    root = Path(os.path.normpath(str(Path(root_dir).absolute())))
    home = Path(os.path.normpath(str(Path(home_dir).absolute()))) if home_dir else None

    with channel_identity.physical_directory(root):
        config_path = root / 'host-config.json'
        raw_config, _ = channel_identity.read_file(config_path, protected=True)
        config = json.loads(raw_config.decode('utf-8'))
        if not isinstance(config, dict):
            raise ValueError('Broker host-config.json must be a JSON object')
        if config.get('runtime') != 'native':
            return {
                'status': 'skipped-non-native',
                'root': str(root),
                'reason': 'Only native Host preview brokers are refreshed automatically',
            }

        installed_version = _read_installed_version(root)
        if release_version and installed_version and _is_downgrade(installed_version, release_version):
            return {
                'status': 'skipped-newer-installed',
                'root': str(root),
                'runtime': 'native',
                'installedVersion': installed_version,
                'releaseVersion': release_version,
                'reason': f'Installed broker version {installed_version} is newer than {release_version}',
            }

        targets, skipped = _planned_native_targets(root, home)
        source_names = sorted({source_name for _, source_name, _, _ in targets})
        loaded = _compile_python_sources(source, source_names)
        _validate_candidate_host_config(source, config_path)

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
                'runtime': 'native',
                'updated': [],
                **({'skipped': skipped} if skipped else {}),
            }

        ctx, check = _acquire_broker_lock(root, lock_timeout)
        try:
            check()
            installed_version = _read_installed_version(root)
            if release_version and installed_version and _is_downgrade(installed_version, release_version):
                return {
                    'status': 'skipped-newer-installed',
                    'root': str(root),
                    'runtime': 'native',
                    'installedVersion': installed_version,
                    'releaseVersion': release_version,
                    'reason': f'Installed broker version {installed_version} is newer than {release_version}',
                }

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
                    'runtime': 'native',
                    'updated': [],
                    **({'skipped': skipped} if skipped else {}),
                }

            backups_root = _ensure_safe_backups_dir(root)
            backup = backups_root / f'upgrade-{time.time_ns()}'
            backup.mkdir(mode=0o700)

            # Phase 1: back up every existing file (including version marker) before replacing any.
            prepared = []
            for index, (label, dest, candidate, mode, existing) in enumerate(to_apply):
                backup_file = None
                if existing is not None:
                    backup_file = backup / f'{index:02d}-{dest.name}'
                    shutil.copy2(dest, backup_file)
                prepared.append((label, dest, candidate, mode, existing is not None, backup_file))

            marker_entry = None
            if release_version:
                marker_dest = root / VERSION_MARKER
                marker_existing = _read_regular_if_exists(marker_dest)
                marker_backup = None
                if marker_existing is not None:
                    marker_backup = backup / f'{len(prepared):02d}-{VERSION_MARKER}'
                    shutil.copy2(marker_dest, marker_backup)
                marker_payload = json.dumps(
                    {'version': release_version, 'updatedAt': time.time()},
                    sort_keys=True,
                ).encode('utf-8')
                marker_entry = (
                    VERSION_MARKER,
                    marker_dest,
                    marker_payload,
                    0o600,
                    marker_existing is not None,
                    marker_backup,
                )

            # Phase 2: replace all files under SIGTERM/BaseException rollback protection.
            # Append to `applied` BEFORE each write so a SIGTERM between os.replace and
            # the next statement never leaves a replaced file out of rollback.
            applied = []
            previous_sigterm = None
            can_handle_sigterm = hasattr(signal, 'SIGTERM')
            if can_handle_sigterm:
                def _on_sigterm(_signum, _frame):
                    raise _RefreshTerminated('Received SIGTERM during preview broker refresh')
                try:
                    previous_sigterm = signal.signal(signal.SIGTERM, _on_sigterm)
                except ValueError:
                    can_handle_sigterm = False

            try:
                for label, dest, candidate, mode, existed, backup_file in prepared:
                    applied.append((label, dest, backup_file, existed))
                    _atomic_write(dest, candidate, mode)
                if marker_entry is not None:
                    label, dest, payload, mode, existed, backup_file = marker_entry
                    applied.append((label, dest, backup_file, existed))
                    _atomic_write(dest, payload, mode)
                check()
            except BaseException as error:
                rollback_errors = _rollback_applied(applied)
                if isinstance(error, (KeyboardInterrupt, SystemExit, _RefreshTerminated)):
                    if rollback_errors:
                        sys.stderr.write(
                            f'Preview broker refresh interrupted; rollback incomplete, backup at {backup}: '
                            + '; '.join(rollback_errors)
                            + '\n',
                        )
                    raise
                if rollback_errors:
                    raise ValueError(
                        f'Failed to replace preview broker consumers (rollback incomplete, backup at {backup}): '
                        f'{error}; rollback errors: {"; ".join(rollback_errors)}',
                    ) from None
                raise ValueError(
                    f'Failed to replace preview broker consumers (rolled back, backup at {backup}): {error}',
                ) from None
            finally:
                if can_handle_sigterm and previous_sigterm is not None:
                    signal.signal(signal.SIGTERM, previous_sigterm)

            return {
                'status': 'updated',
                'root': str(root),
                'runtime': 'native',
                'updated': [label for label, _, _, _, _, _ in prepared],
                'backup': str(backup),
                **({'skipped': skipped} if skipped else {}),
            }
        finally:
            ctx.__exit__(None, None, None)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Refresh installed native preview broker consumers under broker_lock.')
    parser.add_argument('--source', required=True, help='Path to release docker/tailscale directory')
    parser.add_argument('--root', required=True, help='Path to installed native preview broker deployment directory')
    parser.add_argument('--home', default=None, help='Host user home directory (for native AGENTS.md refresh)')
    parser.add_argument('--lock-timeout', type=float, default=25.0, help='Seconds to wait for broker_lock')
    parser.add_argument('--release-version', default=None, help='Calendar version of the release supplying these consumers')
    args = parser.parse_args(argv)
    try:
        result = refresh_broker_consumers(
            source_dir=args.source,
            root_dir=args.root,
            home_dir=args.home,
            lock_timeout=args.lock_timeout,
            release_version=args.release_version,
        )
    except (ValueError, OSError, json.JSONDecodeError, _RefreshTerminated) as error:
        print(json.dumps({'status': 'failed', 'root': args.root, 'error': str(error)}))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
