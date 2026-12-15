import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import type {
  InstallationSettings,
  InstallationSettingsSnapshot,
} from "@getpaseo/protocol/installation-settings";

/** Places within a family run 0 to 99; more accounts share the last place. */
const PLACES_PER_RANK = 100;

/** The family rank plus the account's place over 100, as Settings' Move up and Move down write. */
function rankedOrder(rank: number, place: number): number {
  return rank + Math.min(place, PLACES_PER_RANK - 1) / PLACES_PER_RANK;
}

/**
 * Families and their accounts as Settings lists them: definitions sorted by their stored order,
 * unranked last, ties in `providerDefinitions` order. Definitions of one default connection (no
 * account id, bound to the family's own id everywhere) are one account.
 */
function familyAccounts(definitions: readonly InstallationProvider[]) {
  const sorted = definitions.toSorted(
    (left, right) =>
      (left.policy.order ?? Number.MAX_SAFE_INTEGER) -
      (right.policy.order ?? Number.MAX_SAFE_INTEGER),
  );
  const families = new Map<string, Map<string, InstallationProvider[]>>();
  for (const definition of sorted) {
    // A model gateway is not in the account order: threads never move onto it, Settings' Order
    // section does not list it, and it keeps the place the Providers page gives it.
    if (definition.removed || definition.accountSetup?.provider === "gateway") continue;
    const type = definition.providerType;
    const isDefault =
      !definition.accountId && Object.values(definition.bindings).every((id) => id === type);
    const accountId = isDefault ? `default/${type}` : definition.id;
    const accounts = families.get(type) ?? new Map<string, InstallationProvider[]>();
    accounts.set(accountId, [...(accounts.get(accountId) ?? []), definition]);
    families.set(type, accounts);
  }
  return families;
}

/** Whether every account carries an order and the orders rise with the account's place. */
function placesStamped(accounts: readonly InstallationProvider[][]): boolean {
  let last = Number.NEGATIVE_INFINITY;
  for (const definitions of accounts) {
    const orders = definitions.map((definition) => definition.policy.order);
    if (orders.some((order) => order === undefined || order <= last)) return false;
    last = Math.max(...(orders as number[]));
  }
  return true;
}

/**
 * The definitions with each account's place stamped into its `order` for every family of two or
 * more accounts that lack distinct places: never stamped, or tied after an older app rewrote
 * whole ranks.
 * Daemons sort their accounts by `order` and break ties by their own key order, which can differ
 * from Settings, so moves would otherwise follow another order than the one shown. A family keeps
 * the rank of its first ranked account; unranked families rank after every ranked one, in the
 * order they first appear. Null when nothing changes.
 */
export function stampAccountOrderPlaces(
  definitions: readonly InstallationProvider[],
): InstallationProvider[] | null {
  const ranks = definitions.flatMap((definition) =>
    !definition.removed && definition.policy.order !== undefined
      ? [Math.trunc(definition.policy.order)]
      : [],
  );
  let nextRank = ranks.length ? Math.max(...ranks) + 1 : 0;
  const stamped = new Map<string, number>();
  for (const accounts of familyAccounts(definitions).values()) {
    const list = [...accounts.values()];
    // A single account has no order to keep; Settings and hosts both list it after ranked ones.
    if (list.length < 2 || placesStamped(list)) continue;
    const own = list.flat().find((definition) => definition.policy.order !== undefined)
      ?.policy.order;
    const rank = own === undefined ? nextRank++ : Math.trunc(own);
    list.forEach((account, place) => {
      for (const definition of account) stamped.set(definition.id, rankedOrder(rank, place));
    });
  }
  if (stamped.size === 0) return null;
  const next: InstallationProvider[] = [];
  for (const definition of definitions) {
    const order = stamped.get(definition.id);
    next.push(
      order === undefined || definition.policy.order === order
        ? definition
        : { ...definition, policy: { ...definition.policy, order } },
    );
  }
  return next;
}

/** Settings with every family's places stored; the same object when nothing changes. */
export function settingsWithAccountOrderPlaces(
  settings: InstallationSettings,
): InstallationSettings {
  const providerDefinitions =
    settings.providerDefinitions && stampAccountOrderPlaces(settings.providerDefinitions);
  return providerDefinitions ? { ...settings, providerDefinitions } : settings;
}

/**
 * The snapshot the coordinator commits: places stored in the settings and in every conflict
 * candidate, so the stored copy, the copy daemons are admitted against, the projection and the
 * settled check are one value. The same object when nothing changes.
 */
export function snapshotWithAccountOrderPlaces(
  snapshot: InstallationSettingsSnapshot,
): InstallationSettingsSnapshot {
  const settings = snapshot.settings && settingsWithAccountOrderPlaces(snapshot.settings);
  let changed = settings !== snapshot.settings;
  let conflicts = snapshot.conflicts;
  if (conflicts) {
    const candidates = Object.fromEntries(
      Object.entries(conflicts.candidates).map(([id, candidate]) => {
        const next = settingsWithAccountOrderPlaces(candidate);
        if (next !== candidate) changed = true;
        return [id, next];
      }),
    );
    conflicts = { ...conflicts, candidates };
  }
  if (!changed) return snapshot;
  const next = structuredClone(snapshot);
  if (next.settings && settings) next.settings = settings;
  if (next.conflicts && conflicts) next.conflicts = conflicts;
  return next;
}
