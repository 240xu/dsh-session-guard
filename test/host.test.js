import test from "node:test";
import assert from "node:assert/strict";
import { parseMemoryStat, parsePsi, parseSelfCgroup, collectHostStats } from "../lib/host.js";

test("parses cgroup v2 memory.stat anon and file", () => {
  const value = parseMemoryStat("anon 3145728000\nfile 123456\ninactive_file 99\n");
  assert.equal(value.anonBytes, 3145728000);
  assert.equal(value.fileBytes, 123456);
});

test("parses PSI some averages", () => {
  const value = parsePsi("some avg10=12.34 avg60=5.00 avg300=1.25 total=999\nfull avg10=0.00\n");
  assert.equal(value.someAvg10, 12.34);
  assert.equal(value.someAvg60, 5);
  assert.equal(value.someAvg300, 1.25);
});

test("parses the current cgroup path from /proc/self/cgroup", () => {
  assert.equal(parseSelfCgroup("0::/system.slice/dsh-web.service\n"), "/system.slice/dsh-web.service");
  assert.equal(parseSelfCgroup("garbage\n"), null);
});

test("collects old_space, rss, anon and PSI without throwing", async () => {
  const files = {
    "/sys/fs/cgroup/system.slice/dsh-web.service/memory.stat": "anon 2415919104\nfile 10\n",
    "/proc/pressure/memory": "some avg10=3.50 avg60=2.00 avg300=1.00 total=1\n"
  };
  const value = await collectHostStats({
    readText: async (path) => files[path] ?? "",
    heapSpaces: () => [{ name: "old_space", used_size: 2300000000 }, { name: "new_space", used_size: 1 }],
    memoryUsage: () => ({ rss: 2500000000 }),
    cgroupPath: "/system.slice/dsh-web.service",
    cgroupRoot: "/sys/fs/cgroup",
    pressurePath: "/proc/pressure/memory"
  });
  assert.equal(value.oldSpaceBytes, 2300000000);
  assert.equal(value.rssBytes, 2500000000);
  assert.equal(value.cgroupAnonBytes, 2415919104);
  assert.equal(value.psiSomeAvg10, 3.5);
  assert.deepEqual(value.errors, []);
});

test("missing cgroup/PSI files are reported, not thrown", async () => {
  const value = await collectHostStats({
    readText: async () => { throw new Error("ENOENT"); },
    heapSpaces: () => [],
    memoryUsage: () => ({ rss: 1 }),
    cgroupPath: "/missing",
    cgroupRoot: "/sys/fs/cgroup",
    pressurePath: "/proc/pressure/memory"
  });
  assert.equal(value.cgroupAnonBytes, null);
  assert.equal(value.psiSomeAvg10, null);
  assert.equal(value.errors.length, 2);
});
