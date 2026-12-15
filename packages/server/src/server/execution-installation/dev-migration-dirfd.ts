import { execFile, spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { promisify } from "node:util";
import { DevEnvironmentConflict } from "./dev-environment-state.js";

const execFileAsync = promisify(execFile);

export const DIRFD_CHUNK_BYTES = 1024 * 1024;
export const DIRFD_HASH_CHUNK_BYTES = 16 * 1024 * 1024;
export const DIRFD_DEFAULT_TIMEOUT_MS = 30_000;
const MAX_COMMIT_TIMEOUT_MS = 300_000;

export class DirFdHelperFatalError extends DevEnvironmentConflict {}

export interface Python3Availability {
  available: boolean;
  detail?: string;
}

/**
 * Probes for a working Python 3 interpreter before Step 2 begins, distinguishing a real Python 3
 * runtime from macOS's `/usr/bin/python3` Xcode Command Line Tools stub.
 */
export async function checkPython3Available(): Promise<Python3Availability> {
  try {
    const { stdout } = await execFileAsync(
      "python3",
      ["-I", "-B", "-c", "import sys; print(sys.version_info[0])"],
      { timeout: 5_000, maxBuffer: 16 * 1024 },
    );
    if (stdout.trim() === "3") {
      return { available: true };
    }
    return {
      available: false,
      detail:
        "Python 3 is required for safe Dev data migration, but `python3` did not report version 3.",
    };
  } catch (error) {
    const err = error as { stderr?: string; message?: string; code?: string };
    const stderr = String(err.stderr ?? "");
    const isMacStub =
      /xcode-select|command line developer tools|xcrun/i.test(stderr) ||
      /xcode-select|command line developer tools|xcrun/i.test(err.message ?? "");
    if (isMacStub) {
      return {
        available: false,
        detail:
          "Python 3 is not installed yet (macOS returned the Xcode Command Line Tools stub). Install Xcode Command Line Tools (`xcode-select --install`) or Python 3 on this Host, then click Rescan.",
      };
    }
    return {
      available: false,
      detail:
        "Python 3 (`python3`) was not found on this Host's PATH. Install Python 3 (or Xcode Command Line Tools on macOS) and restart the coordinator, then click Rescan.",
    };
  }
}

const DIRFD_HELPER_SCRIPT = `
import base64, hashlib, json, os, stat, sys, uuid

O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
O_DIRECTORY = getattr(os, "O_DIRECTORY", 0)
O_NONBLOCK = getattr(os, "O_NONBLOCK", 0)
ROOT_FD = 3
HASH_STEP = 65536
OPEN_READS = {}
OPEN_HASHES = {}
OPEN_WRITES = {}
SWEPT_DIRS = set()

def split_rel(rel):
    if not rel or os.path.isabs(rel):
        raise ValueError("invalid relative path")
    parts = [p for p in rel.split("/") if p]
    for p in parts:
        if p in (".", "..") or "\\x00" in p:
            raise ValueError("path traversal refused")
    if not parts:
        raise ValueError("empty relative path")
    return parts

def open_dir_step(parent_fd, name, create):
    flags = os.O_RDONLY | O_DIRECTORY | O_NOFOLLOW
    try:
        return os.open(name, flags, dir_fd=parent_fd)
    except OSError:
        if not create:
            raise
        try:
            os.mkdir(name, 0o700, dir_fd=parent_fd)
        except FileExistsError:
            pass
        return os.open(name, flags, dir_fd=parent_fd)

def open_parent(parts, create):
    cur = ROOT_FD
    opened = []
    try:
        for seg in parts[:-1]:
            nxt = open_dir_step(cur, seg, create)
            opened.append(nxt)
            cur = nxt
        return cur, opened
    except Exception:
        for fd in reversed(opened):
            os.close(fd)
        raise

def close_fds(fds):
    for fd in reversed(fds):
        try:
            os.close(fd)
        except OSError:
            pass

def sweep_stale_tmps(parent_fd):
    try:
        dir_st = os.fstat(parent_fd)
        dir_key = (dir_st.st_dev, dir_st.st_ino)
        if dir_key in SWEPT_DIRS:
            return
        SWEPT_DIRS.add(dir_key)
        active_tmps = {st["tmp"] for st in OPEN_WRITES.values()}
        for name in os.listdir(parent_fd):
            if not (name.startswith(".migrate-") and name.endswith(".tmp")):
                continue
            if name in active_tmps:
                continue
            try:
                st = os.lstat(name, dir_fd=parent_fd)
                if stat.S_ISREG(st.st_mode):
                    os.unlink(name, dir_fd=parent_fd)
            except OSError:
                pass
    except OSError:
        pass

def hash_fd(fd, max_bytes=None):
    h = hashlib.sha256()
    total = 0
    while True:
        want = HASH_STEP if max_bytes is None else min(HASH_STEP, max_bytes - total)
        if want <= 0:
            break
        chunk = os.read(fd, want)
        if not chunk:
            break
        h.update(chunk)
        total += len(chunk)
    return h.hexdigest(), total

def handle_hash_open(req):
    parts = split_rel(req["relPath"])
    prefix_bytes = req.get("prefixBytes")
    parent_fd, opened = open_parent(parts, False)
    try:
        try:
            fd = os.open(parts[-1], os.O_RDONLY | O_NOFOLLOW | O_NONBLOCK, dir_fd=parent_fd)
        except FileNotFoundError:
            return {"ok": True, "exists": False}
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                os.close(fd)
                return {"ok": True, "exists": True, "regular": False}
            if prefix_bytes is not None and st.st_size < prefix_bytes:
                os.close(fd)
                return {"ok": True, "exists": True, "regular": True, "size": st.st_size, "prefixShort": True}
            handle_id = uuid.uuid4().hex
            OPEN_HASHES[handle_id] = {
                "fd": fd,
                "hasher": hashlib.sha256(),
                "remaining": prefix_bytes,
                "size": st.st_size,
            }
            return {"ok": True, "exists": True, "regular": True, "size": st.st_size, "handle": handle_id}
        except Exception:
            try:
                os.close(fd)
            except OSError:
                pass
            raise
    finally:
        close_fds(opened)

def handle_hash_chunk(req):
    handle_id = req["handle"]
    st = OPEN_HASHES.get(handle_id)
    if st is None:
        raise ValueError("unknown hash handle")
    budget = int(req.get("maxBytes", 16777216))
    done = False
    while budget > 0:
        want = min(HASH_STEP, budget)
        if st["remaining"] is not None:
            want = min(want, st["remaining"])
            if want <= 0:
                done = True
                break
        chunk = os.read(st["fd"], want)
        if not chunk:
            done = True
            break
        st["hasher"].update(chunk)
        n = len(chunk)
        budget -= n
        if st["remaining"] is not None:
            st["remaining"] -= n
            if st["remaining"] <= 0:
                done = True
                break
    if done:
        OPEN_HASHES.pop(handle_id, None)
        try:
            os.close(st["fd"])
        except OSError:
            pass
        return {"ok": True, "done": True, "size": st["size"], "sha256": st["hasher"].hexdigest()}
    return {"ok": True, "done": False}

def handle_hash_close(req):
    st = OPEN_HASHES.pop(req["handle"], None)
    if st is not None:
        try:
            os.close(st["fd"])
        except OSError:
            pass
    return {"ok": True}

def handle_read_open(req):
    parts = split_rel(req["relPath"])
    parent_fd, opened = open_parent(parts, False)
    try:
        fd = os.open(parts[-1], os.O_RDONLY | O_NOFOLLOW | O_NONBLOCK, dir_fd=parent_fd)
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("not a regular file")
            handle_id = uuid.uuid4().hex
            OPEN_READS[handle_id] = fd
            return {"ok": True, "handle": handle_id, "size": st.st_size}
        except Exception:
            os.close(fd)
            raise
    finally:
        close_fds(opened)

def handle_read_chunk(req):
    handle_id = req["handle"]
    fd = OPEN_READS.get(handle_id)
    if fd is None:
        raise ValueError("unknown read handle")
    size = int(req.get("maxBytes", 1048576))
    data = os.read(fd, size)
    if not data:
        OPEN_READS.pop(handle_id, None)
        os.close(fd)
        return {"ok": True, "eof": True, "dataBase64": ""}
    return {"ok": True, "eof": False, "dataBase64": base64.b64encode(data).decode("ascii")}

def handle_read_close(req):
    fd = OPEN_READS.pop(req["handle"], None)
    if fd is not None:
        os.close(fd)
    return {"ok": True}

def cleanup_write_state(st):
    try:
        if st["wfd"] is not None:
            os.close(st["wfd"])
            st["wfd"] = None
    except OSError:
        pass
    try:
        os.unlink(st["tmp"], dir_fd=st["parent_fd"])
    except OSError:
        pass
    close_fds(st["opened"])

def handle_write_open(req):
    parts = split_rel(req["relPath"])
    parent_fd, opened = open_parent(parts, True)
    sweep_stale_tmps(parent_fd)
    name = parts[-1]
    tmp = ".migrate-" + uuid.uuid4().hex + ".tmp"
    try:
        wfd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | O_NOFOLLOW, 0o600, dir_fd=parent_fd)
    except Exception:
        close_fds(opened)
        raise
    handle_id = uuid.uuid4().hex
    OPEN_WRITES[handle_id] = {
        "parent_fd": parent_fd,
        "opened": opened,
        "name": name,
        "tmp": tmp,
        "wfd": wfd,
        "hasher": hashlib.sha256(),
    }
    return {"ok": True, "handle": handle_id}

def handle_write_chunk(req):
    st = OPEN_WRITES.get(req["handle"])
    if st is None or st["wfd"] is None:
        raise ValueError("unknown write handle")
    data = base64.b64decode(req["dataBase64"])
    st["hasher"].update(data)
    view = memoryview(data)
    written = 0
    while written < len(data):
        n = os.write(st["wfd"], view[written:])
        if n <= 0:
            raise OSError("short write")
        written += n
    return {"ok": True}

def handle_write_abort(req):
    st = OPEN_WRITES.pop(req["handle"], None)
    if st is not None:
        cleanup_write_state(st)
    return {"ok": True}

def handle_write_commit(req):
    st = OPEN_WRITES.pop(req["handle"], None)
    if st is None:
        raise ValueError("unknown write handle")
    parent_fd = st["parent_fd"]
    name = st["name"]
    tmp = st["tmp"]
    expected_sha = st["hasher"].hexdigest()
    try:
        os.fsync(st["wfd"])
        os.close(st["wfd"])
        st["wfd"] = None

        vfd = os.open(tmp, os.O_RDONLY | O_NOFOLLOW | O_NONBLOCK, dir_fd=parent_fd)
        try:
            actual_sha, _ = hash_fd(vfd)
        finally:
            os.close(vfd)
        if actual_sha != expected_sha:
            raise RuntimeError("integrity mismatch after write")

        try:
            ex_st = os.lstat(name, dir_fd=parent_fd)
            if not stat.S_ISREG(ex_st.st_mode):
                return {"ok": True, "outcome": "conflict", "reason": "non-regular-destination"}
            ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW | O_NONBLOCK, dir_fd=parent_fd)
            try:
                ex_sha, _ = hash_fd(ex_fd)
            finally:
                os.close(ex_fd)
            return {"ok": True, "outcome": "identical" if ex_sha == expected_sha else "conflict"}
        except FileNotFoundError:
            pass

        try:
            os.link(tmp, name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
            return {"ok": True, "outcome": "copied"}
        except FileExistsError:
            ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW | O_NONBLOCK, dir_fd=parent_fd)
            try:
                ex_sha, _ = hash_fd(ex_fd)
            finally:
                os.close(ex_fd)
            return {"ok": True, "outcome": "identical" if ex_sha == expected_sha else "conflict"}
    finally:
        cleanup_write_state(st)

HANDLERS = {
    "hash_open": handle_hash_open,
    "hash_chunk": handle_hash_chunk,
    "hash_close": handle_hash_close,
    "read_open": handle_read_open,
    "read_chunk": handle_read_chunk,
    "read_close": handle_read_close,
    "write_open": handle_write_open,
    "write_chunk": handle_write_chunk,
    "write_commit": handle_write_commit,
    "write_abort": handle_write_abort,
}

try:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            fn = HANDLERS.get(req.get("op"))
            if fn is None:
                raise ValueError("unknown op")
            res = fn(req)
            sys.stdout.write(json.dumps(res) + "\\n")
            sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\\n")
            sys.stdout.flush()
finally:
    for fd in list(OPEN_READS.values()):
        try:
            os.close(fd)
        except OSError:
            pass
    for st in list(OPEN_HASHES.values()):
        try:
            os.close(st["fd"])
        except OSError:
            pass
    for st in list(OPEN_WRITES.values()):
        cleanup_write_state(st)
`;

export interface DirFdStatHashResult {
  exists: boolean;
  regular?: boolean;
  size?: number;
  sha256?: string;
  prefixShort?: boolean;
}

export interface DirFdSession {
  statHash(relPath: string, options?: { prefixBytes?: number }): Promise<DirFdStatHashResult>;
  read(relPath: string): Promise<Buffer>;
  /** Strictly no-clobber atomic write: never overwrites an existing destination file. */
  write(relPath: string, content: Buffer): Promise<"copied" | "identical" | "conflict">;
  /** Streams a file in chunks directly from this session to a target session (strictly no-clobber). */
  streamCopyTo(
    srcRelPath: string,
    destSession: DirFdSession,
    destRelPath: string,
  ): Promise<{ outcome: "copied" | "identical" | "conflict"; bytesCopied: number }>;
  /** Internal chunked write primitive used by streamCopyTo. */
  openWriteStream(relPath: string): Promise<{
    writeChunk(chunk: Buffer): Promise<void>;
    commit(): Promise<"copied" | "identical" | "conflict">;
    abort(): Promise<void>;
  }>;
  close(): Promise<void>;
}

export interface DirFdSessionOptions {
  createRoot?: boolean;
  /** Per-chunk/per-request inactivity timeout in ms (default 30s). */
  timeoutMs?: number;
  /** Test-only override for the Python helper script (e.g. to simulate a stalled helper). */
  helperScriptOverride?: string;
}

function scaledCommitTimeout(baseMs: number, bytesWritten: number): number {
  const extraMs = Math.ceil(bytesWritten / DIRFD_HASH_CHUNK_BYTES) * 5_000;
  return Math.max(baseMs, Math.min(MAX_COMMIT_TIMEOUT_MS, baseMs + extraMs));
}

export async function openDirFdSession(
  rootDir: string,
  options?: DirFdSessionOptions,
): Promise<DirFdSession> {
  if (options?.createRoot) {
    await mkdir(rootDir, { recursive: true, mode: 0o700 });
  }
  const rootHandle = await open(
    rootDir,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  );
  const timeoutMs = options?.timeoutMs ?? DIRFD_DEFAULT_TIMEOUT_MS;
  const script = options?.helperScriptOverride ?? DIRFD_HELPER_SCRIPT;
  let child;
  try {
    child = spawn("python3", ["-I", "-B", "-c", script], {
      stdio: ["pipe", "pipe", "pipe", rootHandle.fd],
    });
  } catch (err) {
    await rootHandle.close().catch(() => {});
    throw new DirFdHelperFatalError(
      `Failed to start descriptor-bound migration I/O helper: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let buffered = "";
  const errChunks: Buffer[] = [];
  let closed = false;
  let fatalError: DirFdHelperFatalError | null = null;
  const pending: Array<{
    resolve: (line: string) => void;
    reject: (err: Error) => void;
  }> = [];

  const failAll = (err: DirFdHelperFatalError) => {
    closed = true;
    fatalError = fatalError ?? err;
    while (pending.length > 0) {
      pending.shift()!.reject(err);
    }
  };

  child.stderr?.on("data", (chunk: Buffer) => errChunks.push(chunk));
  child.stdin?.on("error", (err) => {
    failAll(
      new DirFdHelperFatalError(
        `Descriptor-bound migration I/O helper stdin failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let idx = buffered.indexOf("\n");
    while (idx !== -1) {
      const line = buffered.slice(0, idx);
      buffered = buffered.slice(idx + 1);
      const waiter = pending.shift();
      if (waiter) waiter.resolve(line);
      idx = buffered.indexOf("\n");
    }
  });
  child.on("error", (err) => {
    failAll(
      new DirFdHelperFatalError(
        `Descriptor-bound migration I/O helper failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  });
  child.on("close", (code) => {
    if (pending.length > 0) {
      const detail = Buffer.concat(errChunks).toString("utf8") || `helper exited ${code}`;
      failAll(new DirFdHelperFatalError(`Descriptor-bound migration I/O helper exited: ${detail}`));
    }
    closed = true;
  });

  const request = async <T>(
    payload: Record<string, unknown>,
    requestTimeoutMs: number = timeoutMs,
  ): Promise<T> => {
    if (fatalError) throw fatalError;
    if (closed || !child.stdin) {
      throw new DirFdHelperFatalError("Descriptor-bound migration I/O helper is closed.");
    }
    const line = await new Promise<string>((resolve, reject) => {
      const waiter = {
        resolve: (value: string) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        // Keep waiter in pending so failAll rejects this timed-out request and all queued waiters.
        failAll(
          new DirFdHelperFatalError(
            `Descriptor-bound migration I/O helper timed out after ${requestTimeoutMs}ms.`,
          ),
        );
      }, requestTimeoutMs);
      pending.push(waiter);
      child.stdin!.write(`${JSON.stringify(payload)}\n`, (err) => {
        if (err) {
          const i = pending.indexOf(waiter);
          if (i !== -1) pending.splice(i, 1);
          waiter.reject(
            new DirFdHelperFatalError(
              `Descriptor-bound migration I/O helper write failed: ${err.message}`,
            ),
          );
        }
      });
    });
    const parsed = JSON.parse(line) as { ok: boolean; error?: string } & T;
    if (!parsed.ok) {
      throw new DevEnvironmentConflict(parsed.error ?? "Descriptor-bound migration I/O failed.");
    }
    return parsed;
  };

  const openWriteStream: DirFdSession["openWriteStream"] = async (relPath) => {
    const opened = await request<{ handle: string }>({ op: "write_open", relPath });
    let finished = false;
    let bytesWritten = 0;
    return {
      async writeChunk(chunk: Buffer): Promise<void> {
        if (chunk.length === 0) return;
        bytesWritten += chunk.length;
        await request({
          op: "write_chunk",
          handle: opened.handle,
          dataBase64: chunk.toString("base64"),
        });
      },
      async commit(): Promise<"copied" | "identical" | "conflict"> {
        finished = true;
        const res = await request<{ outcome: "copied" | "identical" | "conflict" }>(
          { op: "write_commit", handle: opened.handle },
          scaledCommitTimeout(timeoutMs, bytesWritten),
        );
        return res.outcome;
      },
      async abort(): Promise<void> {
        if (finished) return;
        finished = true;
        await request({ op: "write_abort", handle: opened.handle }).catch(() => {});
      },
    };
  };

  const session: DirFdSession = {
    async statHash(relPath, statOptions) {
      const opened = await request<{
        exists: boolean;
        regular?: boolean;
        size?: number;
        prefixShort?: boolean;
        handle?: string;
      }>({
        op: "hash_open",
        relPath,
        ...(statOptions?.prefixBytes !== undefined ? { prefixBytes: statOptions.prefixBytes } : {}),
      });
      if (!opened.exists || !opened.regular || opened.prefixShort || !opened.handle) {
        return {
          exists: opened.exists,
          ...(opened.regular !== undefined ? { regular: opened.regular } : {}),
          ...(opened.size !== undefined ? { size: opened.size } : {}),
          ...(opened.prefixShort !== undefined ? { prefixShort: opened.prefixShort } : {}),
        };
      }
      try {
        while (true) {
          const step = await request<{ done: boolean; size?: number; sha256?: string }>({
            op: "hash_chunk",
            handle: opened.handle,
            maxBytes: DIRFD_HASH_CHUNK_BYTES,
          });
          if (step.done) {
            return {
              exists: true,
              regular: true,
              size: step.size ?? opened.size,
              sha256: step.sha256,
            };
          }
        }
      } catch (err) {
        await request({ op: "hash_close", handle: opened.handle }).catch(() => {});
        throw err;
      }
    },
    async read(relPath: string): Promise<Buffer> {
      const opened = await request<{ handle: string; size: number }>({ op: "read_open", relPath });
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        while (true) {
          const res = await request<{ eof: boolean; dataBase64: string }>({
            op: "read_chunk",
            handle: opened.handle,
            maxBytes: DIRFD_CHUNK_BYTES,
          });
          if (res.eof) break;
          const buf = Buffer.from(res.dataBase64, "base64");
          chunks.push(buf);
          total += buf.length;
        }
        return Buffer.concat(chunks, total);
      } catch (err) {
        await request({ op: "read_close", handle: opened.handle }).catch(() => {});
        throw err;
      }
    },
    async write(relPath, content) {
      const stream = await openWriteStream(relPath);
      try {
        for (let offset = 0; offset < content.length; offset += DIRFD_CHUNK_BYTES) {
          await stream.writeChunk(
            content.subarray(offset, Math.min(offset + DIRFD_CHUNK_BYTES, content.length)),
          );
        }
        return await stream.commit();
      } catch (err) {
        await stream.abort();
        throw err;
      }
    },
    async streamCopyTo(srcRelPath, destSession, destRelPath) {
      const opened = await request<{ handle: string; size: number }>({
        op: "read_open",
        relPath: srcRelPath,
      });
      let dest: Awaited<ReturnType<DirFdSession["openWriteStream"]>> | undefined;
      let readClosedByEof = false;
      let bytesCopied = 0;
      try {
        dest = await destSession.openWriteStream(destRelPath);
        while (true) {
          const res = await request<{ eof: boolean; dataBase64: string }>({
            op: "read_chunk",
            handle: opened.handle,
            maxBytes: DIRFD_CHUNK_BYTES,
          });
          if (res.eof) {
            readClosedByEof = true;
            break;
          }
          const buf = Buffer.from(res.dataBase64, "base64");
          bytesCopied += buf.length;
          await dest.writeChunk(buf);
        }
        const outcome = await dest.commit();
        return { outcome, bytesCopied };
      } catch (err) {
        if (dest) await dest.abort();
        if (!readClosedByEof) {
          await request({ op: "read_close", handle: opened.handle }).catch(() => {});
        }
        throw err;
      }
    },
    openWriteStream,
    async close(): Promise<void> {
      if (!closed) {
        closed = true;
        child.stdin?.end();
        if (child.exitCode === null && child.signalCode === null) {
          const closeGraceMs = Math.min(1_500, Math.max(100, timeoutMs));
          const killTimer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }, closeGraceMs);
          try {
            await new Promise<void>((resolve) => {
              child.once("close", () => resolve());
            });
          } finally {
            clearTimeout(killTimer);
          }
        }
      }
      await rootHandle.close().catch(() => {});
    },
  };
  return session;
}

export async function closeDirFdSessions(sessions: Array<DirFdSession | undefined>): Promise<void> {
  await Promise.allSettled(
    sessions.filter((s): s is DirFdSession => Boolean(s)).map((s) => s.close()),
  );
}
