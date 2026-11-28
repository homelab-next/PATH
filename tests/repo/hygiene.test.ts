// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanEnv } from "../helpers/clean-env";

const REPO = join(import.meta.dir, "../..");

function git(...args: string[]): string[] {
  const r = Bun.spawnSync(["git", ...args], { cwd: REPO, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed`);
  return r.stdout.toString().split("\n").filter((l) => l !== "");
}

/** False outside a git checkout (an archive, an installed copy): the tests that read the tree are skipped there. */
const IN_CHECKOUT = Bun.spawnSync(["git", "ls-files", "--error-unmatch", "package.json"], { cwd: REPO, stdout: "pipe", stderr: "pipe" }).exitCode === 0;
const inCheckout = test.skipIf(!IN_CHECKOUT);

/** Tracked and untracked-not-ignored files that exist and read as text; the lock file is left out. */
function textFiles(): { path: string; lines: string[] }[] {
  const paths = [...new Set([...git("ls-files"), ...git("ls-files", "-o", "--exclude-standard")])].sort();
  const out: { path: string; lines: string[] }[] = [];
  for (const path of paths) {
    if (path === "bun.lock" || path.endsWith("/bun.lock")) continue;
    let buf: Buffer;
    try { buf = readFileSync(join(REPO, path)); } catch { continue; }
    if (buf.includes(0)) continue;
    out.push({ path, lines: buf.toString("utf8").split("\n") });
  }
  return out;
}

// An octet is read as a number, so a zero-padded one (01, 010) is judged by its value, not skipped.
const octet = (s: string): number | null => (/^\d{1,3}$/.test(s) && Number(s) <= 255 ? Number(s) : null);

function allowed(p: number[]): boolean {
  const [a, b, c] = p as [number, number, number, number];
  if (a === 127) return true;
  if (p.every((x) => x === 0)) return true;
  if (p.every((x) => x === 255)) return true;
  return (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
}

/** True when the line holds a dotted quad outside loopback and the documentation ranges. */
function addressHit(line: string): boolean {
  for (const m of line.matchAll(/(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d]|\.\d)/g)) {
    const parts = [m[1]!, m[2]!, m[3]!, m[4]!].map(octet);
    if (parts.some((x) => x === null)) continue;
    if (!allowed(parts as number[])) return true;
  }
  return false;
}

inCheckout("no address in the repository is outside loopback and the documentation ranges", () => {
  const hits: string[] = [];
  for (const f of textFiles()) f.lines.forEach((line, i) => { if (addressHit(line)) hits.push(`${f.path}:${i + 1}`); });
  expect(hits).toEqual([]);
});

inCheckout("no file under synth/ or src/synth/ writes out an address of the fake company: internal addresses are computed", () => {
  const why = "the fake company's internal addresses are computed in code ([10, site, net, n].join(\".\")), never written out; a test reads one from the company model or a ground-truth record";
  const files = textFiles().filter((f) => f.path.startsWith("synth/") || f.path.startsWith("src/synth/"));
  expect(files.length).toBeGreaterThan(20);
  const hits: string[] = [];
  for (const f of files) f.lines.forEach((line, i) => { if (addressHit(line)) hits.push(`${f.path}:${i + 1}`); });
  expect({ why, hits }).toEqual({ why, hits: [] });
});

test.skipIf(!IN_CHECKOUT || !process.env.PIVOT_PRIVATE_TERMS)("no private term is in the repository", () => {
  const terms = readFileSync(process.env.PIVOT_PRIVATE_TERMS!, "utf8").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
  terms.forEach((t, n) => { if (t.length < 4) throw new Error(`private term #${n + 1} is under 4 characters`); });
  const lower = terms.map((t) => t.toLowerCase());
  const hits: string[] = [];
  for (const f of textFiles()) {
    f.lines.forEach((line, i) => {
      const l = line.toLowerCase();
      lower.forEach((t, n) => { if (l.includes(t)) hits.push(`${f.path}:${i + 1} (term #${n + 1})`); });
    });
  }
  expect(hits).toEqual([]);
});

inCheckout("every test that spawns a command gives it cleanEnv", () => {
  const bad: string[] = [];
  for (const f of textFiles()) {
    if (!/^tests\/.*\.ts$/.test(f.path) || f.path === "tests/repo/hygiene.test.ts") continue;
    const text = f.lines.join("\n");
    if (!/Bun\.spawn(Sync)?\(/.test(text)) continue;
    const namesCommand = /src\/cli\/|scripts\/|"src",\s*"cli"|"scripts"/.test(text);
    if (namesCommand && !text.includes("cleanEnv(")) bad.push(f.path);
  }
  expect(bad).toEqual([]);
});

inCheckout("every source file starts with the SPDX line (after a shebang, if it has one)", () => {
  const bad = textFiles().filter((f) => /^(src|tests|scripts|sample)\/.*\.(ts|css)$/.test(f.path)
    && !/^(\/\/|\/\*) SPDX-License-Identifier: Apache-2\.0/.test(f.lines[f.lines[0]?.startsWith("#!") ? 1 : 0] ?? "")).map((f) => f.path);
  expect(bad).toEqual([]);
});

const HOST_OK = /^(127\.0\.0\.1|localhost|\[::1\]|(.+\.)?example\.(com|net|org)|.+\.(example|test|invalid|localhost)|github\.com|www\.apache\.org|www\.w3\.org|spdx\.org)$/;
/**
 * True when the line holds an http(s) URL, in any letter case, whose host is not loopback, a reserved example name, or on the short
 * list. Its limits: only http and https URLs are read, so a host after another scheme (trino://, ssh://), a bare host name, or an IPv6
 * address outside a URL is not caught here; dotted quads anywhere are the address test's.
 */
function hostHit(line: string): boolean {
  for (const m of line.matchAll(/https?:\/\/(?:[^\s\/@"'<>)`]*@)?(\[[0-9a-f:.]+\]|[^\s\/:"'<>)`\\{}$]+)/gi)) {
    const host = m[1]!.toLowerCase();
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) continue; // the address test owns these
    if (!HOST_OK.test(host)) return true;
  }
  return false;
}

inCheckout("every URL host in the repository is loopback, a reserved example name, or on the short list", () => {
  const hits: string[] = [];
  for (const f of textFiles()) f.lines.forEach((line, i) => { if (hostHit(line)) hits.push(`${f.path}:${i + 1}`); });
  expect(hits).toEqual([]);
});

// The lines are built from parts so that this file does not hold what it tests for.
test("the scanners catch a zero-padded octet and an upper-case scheme", () => {
  const dot = (...p: string[]): string => p.join(".");
  expect(addressHit(`see ${dot("010", "0", "0", "5")} here`)).toBe(true);
  expect(addressHit(`http://${dot("192", "168", "01", "5")}/`)).toBe(true);
  expect(hostHit(`http://${dot("192", "168", "01", "5")}/`) || addressHit(`http://${dot("192", "168", "01", "5")}/`)).toBe(true);
  expect(hostHit(["HTTPS", "://nas.", "corp", ".lan/"].join(""))).toBe(true);
  expect(hostHit(["Http", "://", "intranet", ".corp/x"].join(""))).toBe(true);
  // what stays allowed
  expect(addressHit(`ping ${dot("127", "0", "0", "1")} and ${dot("192", "0", "2", "10")}`)).toBe(false);
  expect(hostHit("HTTPS://www.example.org/")).toBe(false);
});

inCheckout("no home-directory path is in the repository", () => {
  const hits: string[] = [];
  for (const f of textFiles()) f.lines.forEach((line, i) => { if (/\/(home|Users)\/[A-Za-z0-9._-]+\/|[A-Z]:\\Users\\/.test(line)) hits.push(`${f.path}:${i + 1}`); });
  expect(hits).toEqual([]);
});
