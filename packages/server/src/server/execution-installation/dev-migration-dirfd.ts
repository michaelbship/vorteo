import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { DevEnvironmentConflict } from "./dev-environment-state.js";

export const DIRFD_CHUNK_BYTES = 1024 * 1024;
export const DIRFD_DEFAULT_TIMEOUT_MS = 30_000;

export class DirFdHelperFatalError extends DevEnvironmentConflict {}

const DIRFD_HELPER_SCRIPT = `
import base64, hashlib, json, os, stat, sys, uuid

O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)
O_DIRECTORY = getattr(os, "O_DIRECTORY", 0)
ROOT_FD = 3
HASH_CHUNK = 65536
OPEN_READS = {}
OPEN_WRITES = {}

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

def hash_fd(fd, max_bytes=None):
    h = hashlib.sha256()
    total = 0
    while True:
        want = HASH_CHUNK if max_bytes is None else min(HASH_CHUNK, max_bytes - total)
        if want <= 0:
            break
        chunk = os.read(fd, want)
        if not chunk:
            break
        h.update(chunk)
        total += len(chunk)
    return h.hexdigest(), total

def handle_stat_hash(req):
    parts = split_rel(req["relPath"])
    prefix_bytes = req.get("prefixBytes")
    parent_fd, opened = open_parent(parts, False)
    try:
        try:
            fd = os.open(parts[-1], os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
        except FileNotFoundError:
            return {"ok": True, "exists": False}
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                return {"ok": True, "exists": True, "regular": False}
            if prefix_bytes is not None:
                if st.st_size < prefix_bytes:
                    return {"ok": True, "exists": True, "regular": True, "size": st.st_size, "prefixShort": True}
                sha, _ = hash_fd(fd, prefix_bytes)
                return {"ok": True, "exists": True, "regular": True, "size": st.st_size, "sha256": sha}
            sha, total = hash_fd(fd)
            return {"ok": True, "exists": True, "regular": True, "size": total, "sha256": sha}
        finally:
            os.close(fd)
    finally:
        close_fds(opened)

def handle_read_open(req):
    parts = split_rel(req["relPath"])
    parent_fd, opened = open_parent(parts, False)
    try:
        fd = os.open(parts[-1], os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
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
    replace_if_sha = req.get("replaceIfSha256")
    parent_fd, opened = open_parent(parts, True)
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
        "replace_if_sha": replace_if_sha,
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
    replace_if_sha = st["replace_if_sha"]
    expected_sha = st["hasher"].hexdigest()
    try:
        os.fsync(st["wfd"])
        os.close(st["wfd"])
        st["wfd"] = None

        vfd = os.open(tmp, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
        try:
            actual_sha, _ = hash_fd(vfd)
        finally:
            os.close(vfd)
        if actual_sha != expected_sha:
            raise RuntimeError("integrity mismatch after write")

        existing_regular = False
        try:
            ex_st = os.lstat(name, dir_fd=parent_fd)
            if not stat.S_ISREG(ex_st.st_mode):
                return {"ok": True, "outcome": "conflict", "reason": "non-regular-destination"}
            existing_regular = True
            ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
            try:
                ex_sha, _ = hash_fd(ex_fd)
            finally:
                os.close(ex_fd)
            if ex_sha == expected_sha:
                return {"ok": True, "outcome": "identical"}
            if not replace_if_sha or ex_sha != replace_if_sha:
                return {"ok": True, "outcome": "conflict", "reason": "content-differs"}
        except FileNotFoundError:
            pass

        if existing_regular and replace_if_sha:
            os.replace(tmp, name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
            return {"ok": True, "outcome": "copied"}
        try:
            os.link(tmp, name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
            return {"ok": True, "outcome": "copied"}
        except FileExistsError:
            ex_fd = os.open(name, os.O_RDONLY | O_NOFOLLOW, dir_fd=parent_fd)
            try:
                ex_sha, _ = hash_fd(ex_fd)
            finally:
                os.close(ex_fd)
            return {"ok": True, "outcome": "identical" if ex_sha == expected_sha else "conflict"}
    finally:
        cleanup_write_state(st)

HANDLERS = {
    "stat_hash": handle_stat_hash,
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
  write(
    relPath: string,
    content: Buffer,
    options?: { replaceIfSha256?: string },
  ): Promise<"copied" | "identical" | "conflict">;
  /** Streams a file in chunks directly from this session to a target session without buffering whole files. */
  streamCopyTo(
    srcRelPath: string,
    destSession: DirFdSession,
    destRelPath: string,
    options?: { replaceIfSha256?: string },
  ): Promise<{ outcome: "copied" | "identical" | "conflict"; bytesCopied: number }>;
  /** Internal chunked write primitive used by streamCopyTo. */
  openWriteStream(
    relPath: string,
    options?: { replaceIfSha256?: string },
  ): Promise<{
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

export async function openDirFdSession(
  rootDir: string,
  options?: DirFdSessionOptions,
): Promise<DirFdSession> {
  if (options?.createRoot) {
    await mkdir(rootDir, { recursive: true });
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

  const request = async <T>(payload: Record<string, unknown>): Promise<T> => {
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
            `Descriptor-bound migration I/O helper timed out after ${timeoutMs}ms.`,
          ),
        );
      }, timeoutMs);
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

  const openWriteStream: DirFdSession["openWriteStream"] = async (relPath, writeOptions) => {
    const opened = await request<{ handle: string }>({
      op: "write_open",
      relPath,
      ...(writeOptions?.replaceIfSha256 ? { replaceIfSha256: writeOptions.replaceIfSha256 } : {}),
    });
    let finished = false;
    return {
      async writeChunk(chunk: Buffer): Promise<void> {
        if (chunk.length === 0) return;
        await request({
          op: "write_chunk",
          handle: opened.handle,
          dataBase64: chunk.toString("base64"),
        });
      },
      async commit(): Promise<"copied" | "identical" | "conflict"> {
        finished = true;
        const res = await request<{ outcome: "copied" | "identical" | "conflict" }>({
          op: "write_commit",
          handle: opened.handle,
        });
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
      const res = await request<DirFdStatHashResult>({
        op: "stat_hash",
        relPath,
        ...(statOptions?.prefixBytes !== undefined ? { prefixBytes: statOptions.prefixBytes } : {}),
      });
      return {
        exists: res.exists,
        ...(res.regular !== undefined ? { regular: res.regular } : {}),
        ...(res.size !== undefined ? { size: res.size } : {}),
        ...(res.sha256 !== undefined ? { sha256: res.sha256 } : {}),
        ...(res.prefixShort !== undefined ? { prefixShort: res.prefixShort } : {}),
      };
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
    async write(relPath, content, writeOptions) {
      const stream = await openWriteStream(relPath, writeOptions);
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
    async streamCopyTo(srcRelPath, destSession, destRelPath, writeOptions) {
      const opened = await request<{ handle: string; size: number }>({
        op: "read_open",
        relPath: srcRelPath,
      });
      const dest = await destSession.openWriteStream(destRelPath, writeOptions);
      let bytesCopied = 0;
      try {
        while (true) {
          const res = await request<{ eof: boolean; dataBase64: string }>({
            op: "read_chunk",
            handle: opened.handle,
            maxBytes: DIRFD_CHUNK_BYTES,
          });
          if (res.eof) break;
          const buf = Buffer.from(res.dataBase64, "base64");
          bytesCopied += buf.length;
          await dest.writeChunk(buf);
        }
        const outcome = await dest.commit();
        return { outcome, bytesCopied };
      } catch (err) {
        await dest.abort();
        await request({ op: "read_close", handle: opened.handle }).catch(() => {});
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
