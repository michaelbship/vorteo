import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { FACTORY_CONFIG_PATH } from "@getpaseo/server/factory-lean";
import type { FactoryGitHub, GitHubResponse } from "../project/claims.js";
import { createGitHubWriteBudget, type GitHubWriteCharge } from "./github-write-budget.js";

const exec = promisify(execFile);
const viewerSchema = z.object({ id: z.number().int().positive() });
const reservedRefRoute = /^repos\/[A-Za-z\d][A-Za-z\d-]*\/[A-Za-z\d_.-]+\/git\/refs$/u;
const reservedRefBody = z.strictObject({
  ref: z.string().regex(/^refs\/heads\/factory\/issue-[1-9]\d*$/u),
  sha: z.string().regex(/^[a-f0-9]{40}$/u),
});

export interface OwnerPolicyGitHub extends FactoryGitHub {
  openPolicyPullRequest(
    body: z.input<typeof policyPull>,
    verifyTip: (reader: FactoryGitHub) => Promise<void>,
  ): Promise<GitHubResponse>;
}

interface LeanGitHubClient extends FactoryGitHub {
  ownerPolicyForRepository(repository: string, admission: ReadPolicyAdmission): OwnerPolicyGitHub;
  authorizeGitPush(): Promise<string>;
  postReservedRef(
    route: string,
    body: z.infer<typeof reservedRefBody>,
    finalFence: () => Promise<void>,
  ): Promise<GitHubResponse>;
}

interface Credential {
  token: string;
  viewer: Promise<number> | null;
  cache: Map<string, { etag: string; response: GitHubResponse }>;
}

async function readGitHubToken(): Promise<string> {
  const { stdout } = await exec("gh", ["auth", "token", "--hostname", "github.com"], {
    timeout: 10_000,
  });
  return stdout.trim();
}

function githubUrl(route: string): URL {
  const url = new URL(route.replace(/^\//u, ""), "https://api.github.com/");
  if (url.origin !== "https://api.github.com" || url.username || url.password)
    throw new Error("Invalid GitHub API destination.");
  return url;
}

function readsOnly(method: string, url: URL, body: unknown): boolean {
  if (method === "GET") return true;
  if (
    url.pathname !== "/graphql" ||
    method !== "POST" ||
    !body ||
    typeof body !== "object" ||
    !("query" in body)
  )
    return false;
  return (
    typeof body.query === "string" &&
    /^\s*query\b/u.test(body.query) &&
    !/\bmutation\b/u.test(body.query)
  );
}

type PolicyAdmission = { kind: "known-empty" } | { kind: "registered"; machineCount: number };
type ReadPolicyAdmission = (reader: FactoryGitHub) => Promise<PolicyAdmission>;

const policyBranch = /^vorteo\/factory-policy-[a-f0-9]{64}$/u;
const policySha = z.string().regex(/^[a-f0-9]{40}$/u);
const policyPull = z.strictObject({
  head: z.string().regex(policyBranch),
  base: z.string().min(1),
  title: z.literal("Propose Factory repository policy"),
  body: z.string().min(1),
});
const policyMutation = {
  "/git/trees": z.strictObject({
    base_tree: policySha,
    tree: z.tuple([
      z.strictObject({
        path: z.literal(FACTORY_CONFIG_PATH),
        type: z.literal("blob"),
        mode: z.literal("100644"),
        content: z.string().min(1),
      }),
    ]),
  }),
  "/git/commits": z.strictObject({
    parents: z.tuple([policySha]),
    tree: policySha,
    message: z.literal("Propose Factory repository policy"),
  }),
  "/git/refs": z.strictObject({
    ref: z
      .string()
      .startsWith("refs/heads/")
      .refine((value) => policyBranch.test(value.slice(11))),
    sha: policySha,
  }),
};

function isPolicyMutation(path: string, body: unknown): boolean {
  const schema = Object.entries(policyMutation).find(([route]) => route === path)?.[1];
  return schema?.safeParse(body).success === true;
}

/** Share this instance across the daemon's projects that use the same authenticated account. */
export function createLeanGitHubClient(
  readMachineCount?: (reader: FactoryGitHub) => Promise<number>,
  readToken = readGitHubToken,
  charge: GitHubWriteCharge = createGitHubWriteBudget(),
): LeanGitHubClient {
  let cooldown = 0;
  let credential: Promise<Credential> | undefined;
  let expiresAt = 0;
  async function authenticate(now: number) {
    if (!credential || now >= expiresAt) {
      credential = readToken().then((token): Credential => {
        if (!token) throw new Error("GitHub authentication is unavailable.");
        return { token, viewer: null, cache: new Map() };
      });
      expiresAt = now + 300_000;
    }
    const pending = credential;
    try {
      return await pending;
    } catch {
      if (credential === pending) credential = undefined;
      throw new Error("GitHub authentication is unavailable.");
    }
  }

  function checkCooldown() {
    if (Date.now() < cooldown) {
      throw new Error("GitHub requested a cooldown until " + new Date(cooldown).toISOString());
    }
  }

  async function request(
    auth: Credential,
    method: Parameters<FactoryGitHub["rest"]>[0],
    url: URL,
    body?: string,
    uncached = false,
  ): Promise<GitHubResponse> {
    checkCooldown();
    const { cache } = auth;
    const cacheable = method === "GET" && !uncached;
    const saved = cacheable ? cache.get(url.href) : undefined;
    const headers: Record<string, string> = {
      Authorization: "Bearer " + auth.token,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    };
    if (uncached) headers["Cache-Control"] = "no-cache";
    if (saved) headers["If-None-Match"] = saved.etag;
    const response = await fetch(url, {
      method,
      headers,
      redirect: "error",
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 304 && saved) return saved.response;
    if (response.status === 401) expiresAt = 0;
    const retry = response.headers.get("retry-after");
    if (response.status === 429 || retry)
      cooldown = Date.now() + Math.max(60, Number(retry) || 60) * 1_000;
    const raw = await response.text();
    const result = { status: response.status, body: raw ? JSON.parse(raw) : null };
    const etag = response.headers.get("etag");
    if (cacheable && response.ok && etag) {
      if (cache.size >= 1024) cache.delete(cache.keys().next().value!);
      cache.set(url.href, { etag, response: result });
    }
    return result;
  }

  function boundReader(auth: Credential, uncached: boolean): FactoryGitHub {
    return {
      rest(method, route, body) {
        const url = githubUrl(route);
        if (!readsOnly(method, url, body)) throw new Error("Factory roster access is read-only.");
        return request(
          auth,
          method,
          url,
          method === "GET" ? undefined : JSON.stringify(body),
          uncached,
        );
      },
    };
  }

  function policyCount(admission: PolicyAdmission): number {
    return admission.kind === "known-empty" ? 1 : admission.machineCount;
  }

  async function reserveWrite(auth: Credential, policy?: ReadPolicyAdmission) {
    if (!readMachineCount) throw new Error("Factory GitHub writes require a machine roster.");
    const reader = boundReader(auth, false);
    auth.viewer ??= reader
      .rest("GET", "user")
      .then((response) => {
        const viewer = viewerSchema.safeParse(response.body);
        if (response.status !== 200 || !viewer.success) {
          throw new Error("Factory could not verify the authenticated GitHub viewer.");
        }
        return viewer.data.id;
      })
      .catch((error: unknown) => {
        auth.viewer = null;
        throw error;
      });
    const currentAdmission = policy
      ? policy(reader)
      : readMachineCount(reader).then(
          (machineCount): PolicyAdmission => ({
            kind: "registered",
            machineCount,
          }),
        );
    const [viewer, admission] = await Promise.all([auth.viewer, currentAdmission]);
    checkCooldown();
    await charge(viewer, policyCount(admission));
    auth.cache.clear();
    return admission;
  }

  return {
    async rest(method, route, body) {
      const url = githubUrl(route);
      const payload = method === "GET" ? undefined : JSON.stringify(body);
      const auth = await authenticate(Date.now());
      if (!readsOnly(method, url, body)) await reserveWrite(auth);
      return request(auth, method, url, payload);
    },
    ownerPolicyForRepository(repository, admission) {
      const prefix = `/repos/${repository}`;
      function policyRoute(route: string): URL {
        const url = githubUrl(route);
        if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/"))
          throw new Error("The owner policy proposal may only access its verified repository.");
        return url;
      }
      async function reserveAndRecheck(auth: Credential) {
        const charged = await reserveWrite(auth, admission);
        const reviewed = await admission(boundReader(auth, true));
        if (reviewed.kind !== charged.kind || policyCount(reviewed) !== policyCount(charged))
          throw new Error("The Factory GitHub roster changed during policy proposal admission.");
      }
      return {
        async rest(method, route, body) {
          const url = policyRoute(route);
          const path = url.pathname.slice(prefix.length);
          const mutation = method === "POST" && isPolicyMutation(path, body);
          if (method !== "GET" && !mutation)
            throw new Error("The owner policy proposal may only access its verified repository.");
          const auth = await authenticate(Date.now());
          if (mutation) await reserveAndRecheck(auth);
          const payload = method === "GET" ? undefined : JSON.stringify(body);
          return request(auth, method, url, payload);
        },
        async openPolicyPullRequest(body, verifyTip) {
          const payload = JSON.stringify(policyPull.parse(body));
          const auth = await authenticate(Date.now());
          await reserveAndRecheck(auth);
          await verifyTip({
            rest(method, route) {
              if (method !== "GET") throw new Error("The proposal fence is read-only.");
              return request(auth, method, policyRoute(route), undefined, true);
            },
          });
          return request(auth, "POST", policyRoute(prefix + "/pulls"), payload);
        },
      };
    },
    async authorizeGitPush() {
      const auth = await authenticate(Date.now());
      await reserveWrite(auth);
      return auth.token;
    },
    async postReservedRef(route, body, finalFence) {
      const url = githubUrl(route);
      if (!reservedRefRoute.test(route) || url.pathname !== "/" + route) {
        throw new Error("Invalid Factory reserved-ref destination.");
      }
      const payload = JSON.stringify(reservedRefBody.parse(body));
      const auth = await authenticate(Date.now());
      await reserveWrite(auth);
      await finalFence();
      return request(auth, "POST", url, payload);
    },
  };
}
