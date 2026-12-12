import { readFile } from "node:fs/promises";
import { join } from "node:path";
import v8 from "node:v8";

export function parseMemoryStat(text) {
  const value = { anonBytes: null, fileBytes: null };
  for (const line of String(text).split("\n")) {
    const [key, raw] = line.trim().split(/\s+/);
    if (key === "anon" && Number.isFinite(Number(raw))) value.anonBytes = Number(raw);
    if (key === "file" && Number.isFinite(Number(raw))) value.fileBytes = Number(raw);
  }
  return value;
}

export function parsePsi(text) {
  const value = { someAvg10: null, someAvg60: null, someAvg300: null };
  const match = /some\s+avg10=([0-9.]+)\s+avg60=([0-9.]+)\s+avg300=([0-9.]+)/.exec(String(text));
  if (match !== null) {
    value.someAvg10 = Number(match[1]);
    value.someAvg60 = Number(match[2]);
    value.someAvg300 = Number(match[3]);
  }
  return value;
}

export function parseSelfCgroup(text) {
  for (const line of String(text).split("\n")) {
    if (line.startsWith("0::")) {
      const path = line.slice(3).trim();
      return path === "" ? null : path;
    }
  }
  return null;
}

export async function collectHostStats({
  readText = (path) => readFile(path, "utf8"),
  heapSpaces = () => v8.getHeapSpaceStatistics(),
  memoryUsage = () => process.memoryUsage(),
  cgroupPath,
  cgroupRoot = "/sys/fs/cgroup",
  pressurePath = "/proc/pressure/memory",
  selfCgroupPath = "/proc/self/cgroup"
} = {}) {
  const errors = [];
  let cgroupAnonBytes = null;
  let psiSomeAvg10 = null;
  let oldSpaceBytes = null;
  let heapUsedBytes = 0;
  let rssBytes = null;

  let resolvedCgroup = cgroupPath;
  if (resolvedCgroup === undefined) {
    try {
      resolvedCgroup = parseSelfCgroup(await readText(selfCgroupPath));
    } catch (error) {
      errors.push(`self cgroup: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (resolvedCgroup === null || resolvedCgroup === undefined) {
    errors.push("cgroup path unavailable");
  } else {
    try {
      const stat = await readText(join(cgroupRoot, resolvedCgroup, "memory.stat"));
      cgroupAnonBytes = parseMemoryStat(stat).anonBytes;
    } catch (error) {
      errors.push(`memory.stat: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  try {
    psiSomeAvg10 = parsePsi(await readText(pressurePath)).someAvg10;
  } catch (error) {
    errors.push(`psi: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    const spaces = heapSpaces();
    for (const space of spaces) {
      if (space.name === "old_space") oldSpaceBytes = space.used_size;
      heapUsedBytes += space.used_size;
    }
  } catch (error) {
    errors.push(`heap spaces: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    rssBytes = memoryUsage().rss;
  } catch (error) {
    errors.push(`memory usage: ${error instanceof Error ? error.message : String(error)}`);
  }

  return { oldSpaceBytes, heapUsedBytes, rssBytes, cgroupAnonBytes, psiSomeAvg10, errors };
}
