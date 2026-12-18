import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cp,
  link,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const exporter = fileURLToPath(
  new URL("../src/portfolio-scenario-cli.mjs", import.meta.url),
);
const verifier = fileURLToPath(
  new URL("../src/portfolio-ledger/verify-export-cli.mjs", import.meta.url),
);
const run = (file, ...args) =>
  spawnSync(process.execPath, [file, ...args], { encoding: "utf8" });
const filenames = ["report.json", "report.csv", "report.html", "manifest.json"];

test("verify a copied synthetic export and identify individual failures", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "portfolio-receipt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, "original");
  const copy = join(root, "copied bundle");
  const made = run(exporter, "--example", "--out", original);
  assert.equal(made.status, 0, made.stderr);
  await cp(original, copy, { recursive: true });
  const input = (name) => join(copy, name);
  const verify = () => run(verifier, copy);
  function expectFailure(pattern) {
    const result = verify();
    assert.equal(result.status, 1);
    const output = result.stdout + result.stderr;
    assert.match(output, pattern);
    assert.ok(!output.includes(root), output);
    return result;
  }

  const ok = verify();
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "report.json: OK\nreport.csv: OK\nreport.html: OK\n");
  await Promise.all(
    filenames.map(async (name) =>
      assert.deepEqual(
        await readFile(input(name)),
        await readFile(join(original, name)),
      ),
    ),
  );

  const csv = await readFile(input("report.csv"));
  csv[0] ^= 1;
  await writeFile(input("report.csv"), csv);
  assert.match(
    expectFailure(/^report.csv: SHA-256 mismatch$/m).stdout,
    /^report.json: OK$/m,
  );
  await writeFile(input("report.csv"), csv.subarray(1));
  expectFailure(/^report.csv: byte count mismatch$/m);
  await rm(input("report.html"));
  expectFailure(/^report.html: missing$/m);

  const manifest = JSON.parse(await readFile(input("manifest.json"), "utf8"));
  manifest.files[1] = manifest.files[0];
  await writeFile(input("manifest.json"), JSON.stringify(manifest));
  const invalid = expectFailure(/^manifest.json: .*invalid export manifest$/m);
  assert.equal(invalid.stdout, "");
  await writeFile(input("manifest.json"), "{");
  expectFailure(/^manifest.json: .*invalid export manifest$/m);
});

test("only independent regular files in the copied directory qualify", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "portfolio-receipt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, "original");
  const copy = join(root, "copy");
  const made = run(exporter, "--example", "--out", original);
  assert.equal(made.status, 0, made.stderr);
  await cp(original, copy, { recursive: true });

  const verify = (dir = copy) => run(verifier, dir);
  const expectFailure = (result, pattern) => {
    assert.equal(result.status, 1);
    assert.match(result.stdout + result.stderr, pattern);
    assert.ok(!(result.stdout + result.stderr).includes(root));
  };
  const manifest = join(copy, "manifest.json");
  await writeFile(
    manifest,
    (await readFile(manifest, "utf8")) + " ".repeat(8192),
  );
  expectFailure(verify(), /^manifest\.json: .*invalid export manifest$/m);
  await cp(join(original, "manifest.json"), manifest);

  const report = join(copy, "report.csv");
  const csvFixture = join(copy, "synthetic-csv-fixture");
  const manifestFixture = join(copy, "synthetic-manifest-fixture");
  await cp(report, csvFixture);
  await cp(manifest, manifestFixture);
  await rm(report);
  await link(csvFixture, report);
  expectFailure(verify(), /^report\.csv: not a regular file in the bundle$/m);
  await rm(report);
  await cp(join(original, "report.csv"), report);
  assert.equal(verify().status, 0);

  if (process.platform !== "win32") {
    await rm(report);
    await symlink(csvFixture, report);
    expectFailure(verify(), /^report\.csv: not a regular file in the bundle$/m);
    await rm(report);
    await cp(join(original, "report.csv"), report);

    await rm(manifest);
    await symlink(manifestFixture, manifest);
    expectFailure(verify(), /^manifest\.json: .*invalid export manifest$/m);
    await rm(manifest);
    await cp(join(original, "manifest.json"), manifest);

    const linkedDirectory = join(root, "linked-copy");
    await symlink(copy, linkedDirectory, "dir");
    expectFailure(
      verify(linkedDirectory),
      /^manifest\.json: .*invalid export manifest$/m,
    );
  }

  assert.equal(verify().status, 0);
});
