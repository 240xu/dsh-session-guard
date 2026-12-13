import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);

test("package manifest is installable as a dsh bundle", async () => {
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  assert.equal(pkg.name, "@240xu/dsh-session-guard");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, ">=24");
  assert.equal(pkg.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
  assert.equal(pkg.files.includes("README.zh.md"), true);
  assert.equal(pkg.files.includes("README.i18n.yaml"), true);
});

test("plugin module exports the cordis surface without schemastery", async () => {
  const mod = await import(new URL("lib/plugin.js", root));
  assert.equal(mod.name, "dsh-session-guard");
  assert.deepEqual(mod.inject, []);
  assert.equal(typeof mod.createPlugin, "function");
});

test("bundle patch inserts the plugin entry", async () => {
  const patch = await readFile(new URL("cordis.patch.yml", root), "utf8");
  assert.match(patch, /id: dsh-session-guard/);
  assert.match(patch, /@240xu\/dsh-session-guard/);
});
