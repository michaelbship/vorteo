import {
  antigravityProjectionDigest,
  AntigravitySignInDeliveryError,
  type AntigravityAccessProjection,
} from "./antigravity-signin-delivery.js";
import {
  ANTIGRAVITY_REFRESH_LEAD_MS,
  antigravityAccessProjection,
  needsAntigravityHostRefresh,
} from "./antigravity-signin-host.js";
import type { AntigravityHostGrant } from "./antigravity-signin-token-file.js";
import {
  HostOwnedRefresher,
  type HostGrantAdapter,
  type HostRefresherPorts,
} from "./host-owned-refresher.js";

export type AntigravitySignInRefresherPorts = HostRefresherPorts<
  AntigravityHostGrant,
  AntigravityAccessProjection
>;

const ANTIGRAVITY_GRANTS: HostGrantAdapter<AntigravityHostGrant, AntigravityAccessProjection> = {
  refreshForHost: true,
  project: antigravityAccessProjection,
  digest: antigravityProjectionDigest,
  needsRefresh: needsAntigravityHostRefresh,
  leadMs: ANTIGRAVITY_REFRESH_LEAD_MS,
  error: () => new AntigravitySignInDeliveryError(),
};

/** Host-owned refresh for shared Antigravity accounts. See HostOwnedRefresher. */
export class AntigravitySignInRefresher extends HostOwnedRefresher<
  AntigravityHostGrant,
  AntigravityAccessProjection
> {
  constructor(ports: AntigravitySignInRefresherPorts) {
    super(ports, ANTIGRAVITY_GRANTS);
  }
}
