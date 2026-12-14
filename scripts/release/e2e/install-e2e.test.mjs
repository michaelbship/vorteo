import assert from "node:assert/strict";
import test from "node:test";
import { currentInstallArgs, publishedInstallArgs, readiness } from "./install-e2e.mjs";

const implicit = ["--yes", "--remote=local"];
const hostOnly = ["--yes", "--no-dev-container", "--remote=local"];

test("only a fresh full install explicitly opts into Dev", () => {
  assert.deepEqual(currentInstallArgs("full"), ["--yes", "--dev-container=yes", "--remote=local"]);
  assert.deepEqual(currentInstallArgs("wrap"), implicit);
  assert.deepEqual(currentInstallArgs("host-only"), hostOnly);
  assert.deepEqual(publishedInstallArgs("full"), implicit);
  assert.deepEqual(publishedInstallArgs("host-only"), hostOnly);
});

test("full and wrap require a ready Dev alongside Host, and host-only rejects Dev", () => {
  const host = { kind: "host", ready: true };
  const dev = { kind: "dev", ready: true };
  for (const scenario of ["full", "wrap", "host-only"]) {
    const needsDev = scenario !== "host-only";
    const required = readiness(scenario, { environments: needsDev ? [host, dev] : [host] });
    assert.deepEqual(required.missing, []);
    assert.deepEqual(required.extra, []);
    assert.deepEqual(
      readiness(scenario, { environments: [host] }).missing,
      needsDev ? ["container"] : [],
    );
    assert.deepEqual(readiness(scenario, { environments: [dev] }).missing, ["host"]);
    assert.deepEqual(
      readiness(scenario, { environments: [host, dev] }).extra,
      needsDev ? [] : ["container"],
    );
  }
});
