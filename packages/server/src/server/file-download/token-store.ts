import { randomUUID } from "node:crypto";

export interface DownloadTokenEntry {
  token: string;
  path: string;
  absolutePath: string;
  fileName: string;
  mimeType: string;
  size: number;
  expiresAt: number;
  identity?: string;
}

interface DownloadTokenStoreOptions {
  ttlMs: number;
  now?: () => number;
}

export class DownloadTokenStore {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly tokens = new Map<string, DownloadTokenEntry>();

  constructor(options: DownloadTokenStoreOptions) {
    this.ttlMs = options.ttlMs;
    this.now = options.now ?? (() => Date.now());
  }

  issueToken(input: Omit<DownloadTokenEntry, "token" | "expiresAt">): DownloadTokenEntry {
    this.pruneExpired();
    const token = randomUUID();
    const expiresAt = this.now() + this.ttlMs;
    const entry: DownloadTokenEntry = {
      ...input,
      token,
      expiresAt,
    };
    this.tokens.set(token, entry);
    return entry;
  }

  issuePlaybackToken(entry: DownloadTokenEntry, identity: string): string {
    const token = randomUUID();
    this.tokens.set(token, { ...entry, token, identity, expiresAt: this.now() + 60 * 60 * 1000 });
    return token;
  }

  playbackToken(token: string): DownloadTokenEntry | null {
    const entry = this.tokens.get(token);
    return entry?.identity && entry.expiresAt > this.now() ? entry : null;
  }

  consumeToken(token: string): DownloadTokenEntry | null {
    const entry = this.tokens.get(token);
    if (!entry || entry.identity) {
      return null;
    }

    this.tokens.delete(token);

    if (entry.expiresAt <= this.now()) {
      return null;
    }

    return entry;
  }

  private pruneExpired(): void {
    const now = this.now();
    for (const [token, entry] of this.tokens) {
      if (entry.expiresAt <= now) {
        this.tokens.delete(token);
      }
    }
  }
}
