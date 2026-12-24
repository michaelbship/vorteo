import { createReadStream, createWriteStream } from "node:fs";
import { readFile, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";

const { constants } = zlib;

/** Sidecar extensions next to a served file, in the server's preference order. */
export const SIDECAR_EXTENSIONS = [".zst", ".br", ".gz"];

/** Node 22.15 and 24 ship zstd; older runtimes still write Brotli and gzip copies. */
export const zstdAvailable =
  typeof zlib.createZstdCompress === "function" && typeof zlib.zstdDecompress === "function";

/**
 * Assets are compressed once at build time and served many times, so both codecs run at
 * their slowest, smallest settings. Every sidecar is decoded and compared before it is kept.
 */
function encodings(size, includeZstd) {
  const list = [
    [
      "br",
      () =>
        zlib.createBrotliCompress({
          params: {
            [constants.BROTLI_PARAM_QUALITY]: 11,
            [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
            [constants.BROTLI_PARAM_SIZE_HINT]: size,
          },
        }),
      promisify(zlib.brotliDecompress),
    ],
    ["gz", () => zlib.createGzip({ level: 9 }), promisify(zlib.gunzip)],
  ];
  if (includeZstd) {
    list.unshift([
      "zst",
      () =>
        zlib.createZstdCompress({
          pledgedSrcSize: size,
          params: {
            [constants.ZSTD_c_compressionLevel]: 19,
            [constants.ZSTD_c_checksumFlag]: 1,
          },
        }),
      promisify(zlib.zstdDecompress),
    ]);
  }
  return list;
}

/**
 * Writes and verifies compressed sidecars next to `filePath`, returning the verified sidecar
 * extensions (with leading dot) so callers install only verified copies.
 */
export async function compressFile(filePath, options = {}) {
  const includeZstd = (options.zstd ?? zstdAvailable) && zstdAvailable;
  const original = await readFile(filePath);
  const verified = [];
  for (const [extension, createCompressor, decompress] of encodings(original.length, includeZstd)) {
    const target = `${filePath}.${extension}`;
    // Validate existing sidecars, including ones left by older publishers. A valid copy at a
    // lower level is kept: it serves the same bytes, and rewriting it changes nothing users see.
    const existing = await readFile(target).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      const decoded = await decompress(existing).catch(() => null);
      if (decoded?.equals(original)) {
        verified.push(`.${extension}`);
        continue;
      }
    }
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      // A serving instance must never expose a partially written compressed file.
      await pipeline(createReadStream(filePath), createCompressor(), createWriteStream(temporary));
      const written = await decompress(await readFile(temporary));
      if (!written.equals(original)) throw new Error(`Compressed copy does not match ${filePath}`);
      await rename(temporary, target);
      verified.push(`.${extension}`);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return verified;
}
