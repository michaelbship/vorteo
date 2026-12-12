import { constants, type Stats } from "node:fs";
import { open } from "node:fs/promises";
import type { Request, Response } from "express";

export function mediaIdentity(s: Stats) {
  return [s.dev, s.ino, s.ctimeMs, s.size].join(":");
}

/** Read ranges only from the same file revision the session authorized. */
export async function streamMedia(
  req: Request,
  res: Response,
  file: string,
  identity: string,
  mime: string,
) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let streaming = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || mediaIdentity(stat) !== identity) {
      res.sendStatus(410);
      return;
    }
    res.set({
      "Accept-Ranges": "bytes",
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox",
    });
    const ranges = req.range(stat.size);
    if (ranges === -1 || (stat.size === 0 && req.headers.range)) {
      res.setHeader("Content-Range", "bytes */" + stat.size);
      res.status(416).end();
      return;
    }
    const range =
      Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1
        ? ranges[0]
        : undefined;
    if (range) {
      res.status(206);
      res.setHeader("Content-Range", "bytes " + range.start + "-" + range.end + "/" + stat.size);
    }
    res.setHeader("Content-Length", range ? range.end - range.start + 1 : stat.size);
    if (req.method === "HEAD" || res.destroyed) {
      res.end();
      return;
    }
    const stream = handle.createReadStream(range);
    streaming = true;
    stream.once("error", () => res.destroy());
    res.once("close", () => stream.destroy());
    stream.pipe(res);
  } finally {
    if (!streaming) await handle.close();
  }
}
