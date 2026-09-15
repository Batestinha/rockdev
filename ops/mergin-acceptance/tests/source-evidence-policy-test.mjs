import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { publishReportExclusive } from "../scripts/publish-report.mjs";
import { validateMerginAcceptanceSubnet } from "../scripts/network-subnet.mjs";

const wrapperPath = new URL("../run.sh", import.meta.url);
const exercisePath = new URL("../scripts/exercise.mjs", import.meta.url);

test("acceptance accepts only canonical bounded private subnets", () => {
  for (const subnet of ["10.252.0.0/24", "172.20.1.16/28", "192.168.240.128/25"])
    assert.equal(validateMerginAcceptanceSubnet(subnet), subnet);
  for (const subnet of [undefined, "8.8.8.0/24", "127.0.0.0/24", "100.64.0.0/24", "10.0.0.0/8", "10.0.0.0/29",
    "10.252.0.1/24", "10.252.0.0/24\n", "10.252.0.0/24\nEXTRA=value", "10.252.0.0/24;true", "2001:db8::/24", "10.252.00.0/24"])
    assert.throws(() => validateMerginAcceptanceSubnet(subnet), /canonical private IPv4/u);
});

test("the subnet CLI rejects malformed input without forwarding its contents", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/network-subnet.mjs", import.meta.url)),
    "10.252.0.0/24\nUNTRUSTED=value"], { encoding: "utf8" });
  assert.equal(result.status, 1); assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /UNTRUSTED/u);
});

test("acceptance executes an immutable current-source snapshot and binds retained evidence", async () => {
  const [wrapper, exercise] = await Promise.all([
    readFile(wrapperPath, "utf8"),
    readFile(exercisePath, "utf8"),
  ]);

  assert.match(wrapper, /^set \+x$/mu);
  assert.match(wrapper, /snapshot_checkout_tree "\$\{checkout_root\}"/u);
  assert.match(wrapper, /git -C "\$\{checkout_root\}" archive --format=tar "\$\{commit_tree\}"/u);
  assert.match(
    wrapper,
    /tar --extract --same-permissions --file=- --directory="\$\{stage_one_snapshot\}"/u,
  );
  assert.match(wrapper, /chmod --recursive a-w "\$\{stage_one_snapshot\}"/u);
  assert.match(wrapper, /env -i \\/u);
  assert.match(wrapper, /MERGIN_ACCEPTANCE_NETWORK_SUBNET="\$\{MERGIN_ACCEPTANCE_NETWORK_SUBNET:-10\.252\.0\.0\/24\}" \\/u);
  assert.match(wrapper, /TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE='archived-v1'/u);
  assert.match(wrapper, /archived acceptance cannot be invoked outside its exact private snapshot/u);
  assert.match(wrapper, /MERGIN_ACCEPTANCE_SOURCE_COMMIT="\$\{commit_sha\}"/u);
  assert.match(wrapper, /MERGIN_ACCEPTANCE_SOURCE_TREE="\$\{commit_tree\}"/u);
  assert.match(
    wrapper,
    /MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256="\$\{package_lock_sha256\}"/u,
  );
  assert.match(wrapper, /assert_checkout_unchanged \|\|/u);
  assert.match(wrapper, /report\.source\.checkoutReverifiedUnchanged = true/u);
  assert.match(
    wrapper,
    /if \(\( status == 0 \)\) &&[\s\S]*node "\$\{REPORT_PUBLISHER\}"/u,
  );
  assert.doesNotMatch(wrapper, /install -m 0600 "\$\{REPORT_FILE\}" "\$\{MERGIN_ACCEPTANCE_REPORT_PATH\}"/u);

  assert.match(exercise, /source = Object\.freeze\(\{/u);
  assert.match(exercise, /immutablePrivateSnapshot: true/u);
  assert.match(exercise, /checkoutReverifiedUnchanged: false/u);
  assert.match(exercise, /evidence\.source\?\.commit, source\.commit/u);
  assert.match(exercise, /schemaVersion: 1,\n\s+source,/u);
});

test("an unguarded archived-stage invocation fails before Docker", () => {
  const result = spawnSync(fileURLToPath(wrapperPath), [], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE: "archived-v1",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /archived acceptance received an invalid private root/u);
  assert.doesNotMatch(result.stderr, /Docker|Compose/u);
});

test("the exercise rejects an unbound source identity before network work", () => {
  const result = spawnSync(fileURLToPath(exercisePath), [], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      MERGIN_ACCEPTANCE_URL: "http://127.0.0.1:9",
      MERGIN_ACCEPTANCE_NAMESPACE: "topomare",
      MERGIN_ACCEPTANCE_SCOUT_A_LOGIN: "scout-a",
      MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD: "test-only-a",
      MERGIN_ACCEPTANCE_SCOUT_B_LOGIN: "scout-b",
      MERGIN_ACCEPTANCE_SCOUT_B_PASSWORD: "test-only-b",
      MERGIN_ACCEPTANCE_WORK_DIR: "/tmp/not-created-mergin-acceptance-work",
      MERGIN_ACCEPTANCE_REPORT_PATH: "/tmp/not-created-mergin-acceptance-report.json",
      MERGIN_ACCEPTANCE_SOURCE_COMMIT: "not-a-commit",
      MERGIN_ACCEPTANCE_SOURCE_TREE: "0".repeat(40),
      MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256: "0".repeat(64),
    },
  });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /MERGIN_ACCEPTANCE_SOURCE_COMMIT must be 40 lowercase hexadecimal characters/u,
  );
  assert.doesNotMatch(result.stderr, /ECONNREFUSED/u);
});

test("retained reports are created once with mode 0600 and never overwrite", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "mergin-acceptance-report-test."));
  try {
    const source = join(workspace, "source.json");
    const replacement = join(workspace, "replacement.json");
    const destination = join(workspace, "report.json");
    const symlinkDestination = join(workspace, "report-link.json");
    const symlinkTarget = join(workspace, "symlink-target.json");
    await Promise.all([
      writeFile(source, '{"first":true}\n', { mode: 0o600 }),
      writeFile(replacement, '{"second":true}\n', { mode: 0o600 }),
      writeFile(symlinkTarget, "preserve\n", { mode: 0o600 }),
    ]);
    await Promise.all([chmod(source, 0o600), chmod(replacement, 0o600)]);

    publishReportExclusive(source, destination);
    assert.equal(await readFile(destination, "utf8"), '{"first":true}\n');
    assert.equal((await stat(destination)).mode & 0o777, 0o600);
    assert.throws(() => publishReportExclusive(replacement, destination), /publication failed/u);
    assert.equal(await readFile(destination, "utf8"), '{"first":true}\n');

    await symlink(symlinkTarget, symlinkDestination);
    assert.throws(
      () => publishReportExclusive(replacement, symlinkDestination),
      /publication failed/u,
    );
    assert.equal(await readFile(symlinkTarget, "utf8"), "preserve\n");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
