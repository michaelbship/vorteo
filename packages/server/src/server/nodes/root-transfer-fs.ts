import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import path from "node:path";

const PYTHON_CANDIDATES = [
  "/usr/bin/python3",
  "/opt/homebrew/bin/python3",
  "/usr/local/bin/python3",
];

/**
 * Self-contained root-bound POSIX dir_fd helper.
 * Every open, mkdir, stat, link, rename, and unlink stays pinned to open directory file
 * descriptors walked step-by-step from `root_fd` with O_NOFOLLOW — never re-resolving
 * pathnames across push, pull, commit, or cleanup.
 */
const ROOT_TRANSFER_PYTHON_HELPER = `
import errno, hashlib, json, os, stat, sys

DIR_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
ROOT_FLAGS = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_CLOEXEC", 0)
READ_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)
STAGE_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0)

def write_json(obj):
    sys.stdout.buffer.write((json.dumps(obj, separators=(",", ":")) + "\\n").encode("utf-8"))
    sys.stdout.buffer.flush()

def require_dir_fd_support():
    required = (os.open, os.mkdir, os.stat, os.link, os.rename, os.unlink)
    if not all(fn in os.supports_dir_fd for fn in required):
        raise OSError(errno.ENOSYS, "POSIX dir_fd operations are unsupported on this platform")

def open_step_dir(parent_fd, seg, create_missing):
    try:
        return os.open(seg, DIR_FLAGS, dir_fd=parent_fd)
    except FileNotFoundError:
        if not create_missing:
            raise
        try:
            os.mkdir(seg, 0o755, dir_fd=parent_fd)
        except FileExistsError:
            pass
        return os.open(seg, DIR_FLAGS, dir_fd=parent_fd)
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.EMLINK):
            raise OSError(errno.ELOOP, f"Host transfer refused: parent directory traverses a symbolic link: {seg}")
        if e.errno == errno.ENOTDIR:
            try:
                st = os.stat(seg, dir_fd=parent_fd, follow_symlinks=False)
                if stat.S_ISLNK(st.st_mode):
                    raise OSError(errno.ELOOP, f"Host transfer refused: parent directory traverses a symbolic link: {seg}")
            except OSError as st_err:
                if st_err.errno == errno.ELOOP:
                    raise
            raise OSError(errno.ENOTDIR, f"Host transfer refused: parent path component is not a directory: {seg}")
        raise

def walk_parent_fd(root_fd, parent_segments, mode):
    # mode: "require-existing" | "allow-missing-tail" | "create-missing"
    cur_fd = os.dup(root_fd)
    try:
        for seg in parent_segments:
            try:
                next_fd = open_step_dir(cur_fd, seg, mode == "create-missing")
            except FileNotFoundError:
                if mode == "allow-missing-tail":
                    os.close(cur_fd)
                    return None
                raise
            os.close(cur_fd)
            cur_fd = next_fd
        return cur_fd
    except Exception:
        try:
            os.close(cur_fd)
        except OSError:
            pass
        raise

def assert_target_not_symlink(parent_fd, name):
    try:
        st = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if stat.S_ISLNK(st.st_mode):
        raise OSError(errno.ELOOP, f"Host transfer refused: destination is a symbolic link: {name}")
    return st

def read_exact(stream, length):
    chunks = []
    remaining = length
    while remaining > 0:
        data = stream.read(remaining)
        if not data:
            raise EOFError("unexpected EOF while reading binary frame")
        chunks.append(data)
        remaining -= len(data)
    return b"".join(chunks)

def run_push(cfg):
    root_fd = os.open(cfg["root"], ROOT_FLAGS)
    parent_fd = None
    file_fd = None
    try:
        segs = cfg["segments"]
        parent_fd = walk_parent_fd(root_fd, segs[:-1], "require-existing")
        final_name = segs[-1]
        try:
            file_fd = os.open(final_name, READ_FLAGS, dir_fd=parent_fd)
        except OSError as e:
            if e.errno in (errno.ELOOP, errno.EMLINK):
                raise OSError(errno.ELOOP, f"Host transfer refused: source is a symbolic link: {final_name}")
            raise
        st = os.fstat(file_fd)
        if not stat.S_ISREG(st.st_mode):
            raise OSError(errno.EINVAL, f"Host transfer refused: source is not a regular file: {final_name}")
        h = hashlib.sha256()
        offset = 0
        while offset < st.st_size:
            data = os.pread(file_fd, min(262144, st.st_size - offset), offset)
            if not data:
                break
            h.update(data)
            offset += len(data)
        pst = os.fstat(parent_fd)
        write_json({
            "ok": True,
            "size": st.st_size,
            "sha256": h.hexdigest(),
            "parentDev": pst.st_dev,
            "parentIno": pst.st_ino,
        })
        while True:
            line = sys.stdin.buffer.readline()
            if not line:
                break
            cmd = json.loads(line.decode("utf-8"))
            op = cmd.get("op")
            if op == "read":
                off = int(cmd["offset"])
                length = int(cmd["length"])
                buf = os.pread(file_fd, length, off)
                write_json({"ok": True, "len": len(buf)})
                if buf:
                    sys.stdout.buffer.write(buf)
                    sys.stdout.buffer.flush()
            elif op == "close":
                write_json({"ok": True})
                break
            else:
                write_json({"ok": False, "error": f"unknown push op: {op}"})
    finally:
        for fd in (file_fd, parent_fd, root_fd):
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass

def cleanup_staged(parent_fd, tmp_fd, tmp_name):
    if tmp_fd is not None:
        try:
            os.close(tmp_fd)
        except OSError:
            pass
    if parent_fd is not None and tmp_name is not None:
        try:
            os.unlink(tmp_name, dir_fd=parent_fd)
        except OSError:
            pass

def run_pull(cfg):
    root_fd = os.open(cfg["root"], ROOT_FLAGS)
    parent_fd = None
    tmp_fd = None
    tmp_name = None
    tmp_identity = None
    committed = False
    segs = cfg["segments"]
    parent_segs = segs[:-1]
    final_name = segs[-1]
    allow_overwrite = bool(cfg["allowOverwrite"])
    sim_link_err = cfg.get("simulateLinkErrorCode")
    h = hashlib.sha256()
    try:
        # Step 1: preflight without creating missing directories.
        pre_fd = walk_parent_fd(root_fd, parent_segs, "allow-missing-tail")
        if pre_fd is not None:
            try:
                existing = assert_target_not_symlink(pre_fd, final_name)
                if existing is not None and not allow_overwrite:
                    raise OSError(errno.EEXIST, f"Destination file already exists and overwrite is false: {final_name}")
            finally:
                os.close(pre_fd)
        write_json({"ok": True, "preflight": True})

        while True:
            line = sys.stdin.buffer.readline()
            if not line:
                break
            cmd = json.loads(line.decode("utf-8"))
            op = cmd.get("op")
            if op == "stage":
                parent_fd = walk_parent_fd(root_fd, parent_segs, "create-missing")
                existing = assert_target_not_symlink(parent_fd, final_name)
                if existing is not None and not allow_overwrite:
                    raise OSError(errno.EEXIST, f"Destination file already exists and overwrite is false: {final_name}")
                candidate_tmp = f".{final_name}.vorteo-part-{os.getpid()}-{os.urandom(6).hex()}"
                tmp_fd = os.open(candidate_tmp, STAGE_FLAGS, 0o644, dir_fd=parent_fd)
                tmp_name = candidate_tmp
                tst = os.fstat(tmp_fd)
                tmp_identity = (tst.st_dev, tst.st_ino)
                pst = os.fstat(parent_fd)
                write_json({"ok": True, "tmpName": tmp_name, "parentDev": pst.st_dev, "parentIno": pst.st_ino})
            elif op == "write":
                if tmp_fd is None:
                    raise RuntimeError("pull session not staged")
                length = int(cmd["len"])
                data = read_exact(sys.stdin.buffer, length)
                h.update(data)
                view = memoryview(data)
                written = 0
                while written < len(view):
                    n = os.write(tmp_fd, view[written:])
                    if n <= 0:
                        raise OSError(errno.EIO, "short write")
                    written += n
                write_json({"ok": True})
            elif op == "commit":
                if parent_fd is None or tmp_fd is None or tmp_name is None:
                    raise RuntimeError("pull session not staged")
                actual_sha = h.hexdigest()
                expected_sha = cmd.get("expectedSha256")
                if expected_sha and actual_sha != expected_sha:
                    raise ValueError(f"Pulled file SHA-256 mismatch (expected {expected_sha}, got {actual_sha})")
                os.fsync(tmp_fd)
                os.close(tmp_fd)
                tmp_fd = None
                cur_tmp_st = os.stat(tmp_name, dir_fd=parent_fd, follow_symlinks=False)
                if (cur_tmp_st.st_dev, cur_tmp_st.st_ino) != tmp_identity:
                    raise OSError(errno.EIO, "Host transfer refused: staged temp file identity changed")
                assert_target_not_symlink(parent_fd, final_name)
                if allow_overwrite:
                    os.rename(tmp_name, final_name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
                    committed = True
                    tmp_name = None
                else:
                    try:
                        if sim_link_err:
                            err_no = getattr(errno, sim_link_err, errno.ENOSYS)
                            raise OSError(err_no, f"simulated {sim_link_err}")
                        os.link(tmp_name, final_name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
                    except FileExistsError:
                        raise OSError(errno.EEXIST, f"Destination file already exists and overwrite is false: {final_name}")
                    except OSError as e:
                        code_name = errno.errorcode.get(e.errno, str(e.errno))
                        raise OSError(e.errno, f"Host transfer refused: atomic no-replace commit is unavailable ({code_name})")
                    committed = True
                    try:
                        os.unlink(tmp_name, dir_fd=parent_fd)
                    finally:
                        tmp_name = None
                write_json({"ok": True, "sha256": h.hexdigest()})
                break
            elif op == "abort":
                cleanup_staged(parent_fd, tmp_fd, tmp_name)
                tmp_fd = None
                tmp_name = None
                write_json({"ok": True})
                break
            else:
                write_json({"ok": False, "error": f"unknown pull op: {op}"})
    finally:
        if not committed:
            cleanup_staged(parent_fd, tmp_fd, tmp_name)
        for fd in (parent_fd, root_fd):
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass

def main():
    try:
        require_dir_fd_support()
        cfg = json.loads(sys.argv[1])
        if cfg["mode"] == "push":
            run_push(cfg)
        elif cfg["mode"] == "pull":
            run_pull(cfg)
        else:
            raise ValueError(f"unsupported mode: {cfg.get('mode')}")
    except Exception as e:
        write_json({"ok": False, "error": str(e)})
        sys.exit(1)

if __name__ == "__main__":
    main()
`;

function isSameOrWithinDir(candidatePath: string, rootPath: string): boolean {
  const normRoot = path.resolve(rootPath);
  const normCandidate = path.resolve(candidatePath);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCandidate.startsWith(prefix);
}

export function computeRelativeSegmentsInRoot(
  localPath: string,
  authorizedRoot: string,
  realRoot: string,
): string[] {
  const resolvedRoot = path.resolve(authorizedRoot);
  const resolvedLocal = path.isAbsolute(localPath)
    ? path.resolve(localPath)
    : path.resolve(realRoot, localPath);
  let rel: string;
  if (isSameOrWithinDir(resolvedLocal, realRoot)) {
    rel = path.relative(realRoot, resolvedLocal);
  } else if (isSameOrWithinDir(resolvedLocal, resolvedRoot)) {
    rel = path.relative(resolvedRoot, resolvedLocal);
  } else {
    throw new Error(
      `Host transfer refused: path "${localPath}" is outside the authorized workspace root`,
    );
  }
  const segments = rel.split(path.sep).filter((seg) => seg.length > 0 && seg !== ".");
  if (segments.length === 0 || segments.includes("..")) {
    throw new Error(
      `Host transfer refused: path "${localPath}" is outside the authorized workspace root`,
    );
  }
  return segments;
}

async function resolvePythonExecutable(override?: string): Promise<string> {
  if (override) {
    return override;
  }
  for (const candidate of PYTHON_CANDIDATES) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return "python3";
}

class BinaryLineReader {
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;
  private failure: Error | null = null;
  private waiter: (() => void) | null = null;

  constructor(proc: ChildProcessWithoutNullStreams) {
    proc.stdout.on("data", (chunk: Buffer) => {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      this.notify();
    });
    proc.stdout.on("end", () => {
      this.ended = true;
      this.notify();
    });
    proc.on("error", (err) => {
      this.failure = err;
      this.ended = true;
      this.notify();
    });
    proc.on("exit", (code) => {
      if (code && code !== 0 && !this.failure) {
        this.failure = new Error(`Root-bound transfer helper exited with code ${code}`);
      }
      this.ended = true;
      this.notify();
    });
  }

  private notify(): void {
    const fn = this.waiter;
    this.waiter = null;
    fn?.();
  }

  private waitMore(): Promise<void> {
    if (this.ended) {
      return Promise.reject(
        this.failure ?? new Error("Root-bound transfer helper closed stdout unexpectedly"),
      );
    }
    return new Promise((resolve) => {
      this.waiter = resolve;
    });
  }

  async readJsonLine<T extends Record<string, unknown>>(): Promise<T> {
    while (true) {
      const nl = this.buffer.indexOf(0x0a);
      if (nl !== -1) {
        const line = this.buffer.subarray(0, nl).toString("utf8");
        this.buffer = this.buffer.subarray(nl + 1);
        return JSON.parse(line) as T;
      }
      await this.waitMore();
    }
  }

  async readExact(length: number): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0);
    while (this.buffer.length < length) {
      await this.waitMore();
    }
    const out = Buffer.from(this.buffer.subarray(0, length));
    this.buffer = this.buffer.subarray(length);
    return out;
  }
}

async function writeStreamChunk(
  proc: ChildProcessWithoutNullStreams,
  data: Buffer | string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    proc.stdin.write(data, (err) => {
      if (err) {
        reject(err);
      } else {
        resolve();
      }
    });
  });
}

async function spawnRootTransferHelper(
  cfg: Record<string, unknown>,
  pythonExecutable?: string,
): Promise<{
  proc: ChildProcessWithoutNullStreams;
  reader: BinaryLineReader;
  stderrRef: { text: string };
}> {
  const python = await resolvePythonExecutable(pythonExecutable);
  const stderrRef = { text: "" };
  const proc = spawn(python, ["-I", "-B", "-c", ROOT_TRANSFER_PYTHON_HELPER, JSON.stringify(cfg)], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc.stderr.on("data", (chunk: Buffer) => {
    if (stderrRef.text.length < 4096) {
      stderrRef.text += chunk.toString("utf8");
    }
  });
  const reader = new BinaryLineReader(proc);
  return { proc, reader, stderrRef };
}

function formatHelperError(
  res: { ok?: boolean; error?: string },
  stderrText: string,
  fallback: string,
): Error {
  if (res.error) return new Error(res.error);
  const trimmed = stderrText.trim();
  return new Error(trimmed ? `${fallback}: ${trimmed}` : fallback);
}

export interface RootPushSession {
  size: number;
  sha256: string;
  finalPath: string;
  readChunk: (offset: number, length: number) => Promise<Buffer>;
  close: () => Promise<void>;
}

export async function openRootPushSession(
  authorizedRoot: string,
  localPath: string,
  options?: { pythonExecutable?: string },
): Promise<RootPushSession> {
  const realRoot = await realpath(authorizedRoot);
  const segments = computeRelativeSegmentsInRoot(localPath, authorizedRoot, realRoot);
  const finalPath = path.join(realRoot, ...segments);

  let helper: Awaited<ReturnType<typeof spawnRootTransferHelper>>;
  try {
    helper = await spawnRootTransferHelper(
      { mode: "push", root: realRoot, segments },
      options?.pythonExecutable,
    );
  } catch (err) {
    throw new Error("Host transfer refused: root-bound POSIX dir_fd helper is unavailable", {
      cause: err,
    });
  }

  const { proc, reader, stderrRef } = helper;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await writeStreamChunk(proc, `${JSON.stringify({ op: "close" })}\n`);
      await reader.readJsonLine().catch(() => {});
    } catch {
      // ignore on shutdown
    }
    proc.stdin.end();
    proc.kill("SIGTERM");
  };

  try {
    const init = await reader.readJsonLine<{
      ok: boolean;
      error?: string;
      size?: number;
      sha256?: string;
    }>();
    if (!init.ok || init.size === undefined || !init.sha256) {
      throw formatHelperError(init, stderrRef.text, "Host transfer push initialization failed");
    }
    return {
      size: init.size,
      sha256: init.sha256,
      finalPath,
      readChunk: async (offset: number, length: number) => {
        await writeStreamChunk(proc, `${JSON.stringify({ op: "read", offset, length })}\n`);
        const hdr = await reader.readJsonLine<{ ok: boolean; error?: string; len?: number }>();
        if (!hdr.ok || hdr.len === undefined) {
          throw formatHelperError(hdr, stderrRef.text, "Host transfer push chunk read failed");
        }
        return reader.readExact(hdr.len);
      },
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

export interface RootPullSession {
  finalPath: string;
  stage: () => Promise<{ tmpName: string; parentDev: number; parentIno: number }>;
  writeChunk: (chunk: Buffer) => Promise<void>;
  commit: (expectedSha256?: string) => Promise<{ sha256: string }>;
  abort: () => Promise<void>;
}

export async function openRootPullSession(
  authorizedRoot: string,
  localPath: string,
  options: {
    allowOverwrite: boolean;
    pythonExecutable?: string;
    simulateLinkErrorCode?: string;
  },
): Promise<RootPullSession> {
  const realRoot = await realpath(authorizedRoot);
  const segments = computeRelativeSegmentsInRoot(localPath, authorizedRoot, realRoot);
  const finalPath = path.join(realRoot, ...segments);

  let helper: Awaited<ReturnType<typeof spawnRootTransferHelper>>;
  try {
    helper = await spawnRootTransferHelper(
      {
        mode: "pull",
        root: realRoot,
        segments,
        allowOverwrite: options.allowOverwrite,
        ...(options.simulateLinkErrorCode
          ? { simulateLinkErrorCode: options.simulateLinkErrorCode }
          : {}),
      },
      options.pythonExecutable,
    );
  } catch (err) {
    throw new Error("Host transfer refused: root-bound POSIX dir_fd helper is unavailable", {
      cause: err,
    });
  }

  const { proc, reader, stderrRef } = helper;
  let finished = false;
  const abort = async () => {
    if (finished) return;
    finished = true;
    try {
      await writeStreamChunk(proc, `${JSON.stringify({ op: "abort" })}\n`);
      await reader.readJsonLine().catch(() => {});
    } catch {
      // helper cleans up staged temp file in its finally block on EOF/exit
    }
    proc.stdin.end();
    proc.kill("SIGTERM");
  };

  try {
    const preflight = await reader.readJsonLine<{ ok: boolean; error?: string }>();
    if (!preflight.ok) {
      throw formatHelperError(preflight, stderrRef.text, "Host transfer pull preflight failed");
    }
  } catch (err) {
    await abort();
    throw err;
  }

  return {
    finalPath,
    stage: async () => {
      await writeStreamChunk(proc, `${JSON.stringify({ op: "stage" })}\n`);
      const res = await reader.readJsonLine<{
        ok: boolean;
        error?: string;
        tmpName?: string;
        parentDev?: number;
        parentIno?: number;
      }>();
      if (!res.ok || !res.tmpName || res.parentDev === undefined || res.parentIno === undefined) {
        throw formatHelperError(res, stderrRef.text, "Host transfer pull staging failed");
      }
      return { tmpName: res.tmpName, parentDev: res.parentDev, parentIno: res.parentIno };
    },
    writeChunk: async (chunk: Buffer) => {
      await writeStreamChunk(proc, `${JSON.stringify({ op: "write", len: chunk.length })}\n`);
      if (chunk.length > 0) {
        await writeStreamChunk(proc, chunk);
      }
      const res = await reader.readJsonLine<{ ok: boolean; error?: string }>();
      if (!res.ok) {
        throw formatHelperError(res, stderrRef.text, "Host transfer pull write failed");
      }
    },
    commit: async (expectedSha256?: string) => {
      await writeStreamChunk(
        proc,
        `${JSON.stringify({ op: "commit", ...(expectedSha256 ? { expectedSha256 } : {}) })}\n`,
      );
      const res = await reader.readJsonLine<{ ok: boolean; error?: string; sha256?: string }>();
      finished = true;
      proc.stdin.end();
      if (!res.ok || !res.sha256) {
        proc.kill("SIGTERM");
        throw formatHelperError(res, stderrRef.text, "Host transfer pull commit failed");
      }
      return { sha256: res.sha256 };
    },
    abort,
  };
}
