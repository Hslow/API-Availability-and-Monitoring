import assert from "node:assert/strict";
import test from "node:test";
import { buildEnv, parseEnv } from "./run.mjs";

test("parseEnv reads KEY=VALUE, ignores comments, strips quotes", () => {
  const e = parseEnv("# c\nPORT=3000\nDB_PASSWORD=\"s3cret\"\n  HOST = 10.0.0.1 \nBAD LINE\n#X=1\n");
  assert.deepEqual(e, { PORT: "3000", DB_PASSWORD: "s3cret", HOST: "10.0.0.1" });
});
test("defaults apply when nothing is set", () => {
  const e = buildEnv({}, {});
  assert.equal(e.HOST, "127.0.0.1");
  assert.equal(e.ALLOW_LOOPBACK_TARGETS, "true");
  assert.equal(e.DISCOVERY_URL, "http://127.0.0.1:4100");
  assert.equal(e.REPORT_SERVICE_URL, "http://127.0.0.1:5000");
});
test("a blank value in backend/.env counts as unset", () => {
  assert.equal(buildEnv({ REPORT_SERVICE_URL: "", HOST: " " }, {}).HOST, "127.0.0.1");
});
test("a value in backend/.env wins over the launcher default (the launcher leaves it alone)", () => {
  const e = buildEnv({ HOST: "0.0.0.0", ALLOW_LOOPBACK_TARGETS: "false" }, {});
  assert.equal(e.HOST, undefined);                 // not overridden here, so dotenv supplies the file's value
  assert.equal(e.ALLOW_LOOPBACK_TARGETS, undefined);
});
test("a value from the shell wins too", () => {
  assert.equal(buildEnv({}, { HOST: "0.0.0.0" }).HOST, "0.0.0.0");
});
test("custom ports flow into the URLs", () => {
  const e = buildEnv({}, { DISCOVERY_PORT: "4200", REPORT_PORT: "5100" });
  assert.equal(e.DISCOVERY_URL, "http://127.0.0.1:4200");
  assert.equal(e.REPORT_SERVICE_URL, "http://127.0.0.1:5100");
});

import { discoveryEnv } from "./run.mjs";
test("discovery tuning keys from backend/.env are passed on; the shell still wins; other keys are not leaked", () => {
  const f = { SCAN_PORTS: "3000-3100", SLOW_MS: "500", DB_PASSWORD: "x" };
  assert.deepEqual(discoveryEnv(f, {}), { SCAN_PORTS: "3000-3100", SLOW_MS: "500" });
  assert.deepEqual(discoveryEnv(f, { SLOW_MS: "900" }), { SCAN_PORTS: "3000-3100" });
});
