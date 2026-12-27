#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const repo = "yingqing-dev/steam-market-connector";
const binary = "steam-market-darwin-arm64";
const names = [binary, binary + ".sha256"];
const usage = "Usage: bun run release:mac vX.Y.Z [--upload]";
const root = resolve(import.meta.dir, "..");
const log = (message: string) => {
  if (import.meta.main) console.log(message);
};

export function parseArgs(args: string[]) {
  const [tag, flag] = args;
  if (
    !tag ||
    !/^v\d+\.\d+\.\d+$/.test(tag) ||
    args.length > 2 ||
    (flag !== undefined && flag !== "--upload")
  )
    throw new Error(usage);
  return { tag, upload: flag === "--upload" };
}

function sha256(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function build(tag: string, ref: string, work: string, output: string) {
  // Only build the tagged source. Never copy a developer's .env or Steam data.
  const archive = join(work, "source.tar");
  execFileSync(
    "git",
    [
      "archive",
      "--output",
      archive,
      ref,
      "src",
      "package.json",
      "bun.lock",
      "tsconfig.json",
    ],
    { cwd: root },
  );
  execFileSync("tar", ["-xf", archive, "-C", work]);
  const pkg = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
  if (
    "v" + pkg.version !== tag ||
    pkg.packageManager !== "bun@" + Bun.version
  ) {
    throw new Error(
      `Expected v${pkg.version} and ${pkg.packageManager}, got ${tag} and bun@${Bun.version}`,
    );
  }
  const opts = { cwd: work, stdio: "inherit" } as const;
  execFileSync(
    process.execPath,
    ["install", "--frozen-lockfile", "--ignore-scripts"],
    opts,
  );
  const file = join(output, binary);
  execFileSync(
    process.execPath,
    [
      "compile",
      "--trim",
      "--compile-autoload-dotenv",
      "--compile-autoload-bunfig",
      "src/cli.ts",
      "--outfile",
      file,
    ],
    opts,
  );
  execFileSync("codesign", ["--verify", file]);
  const fee = JSON.parse(
    execFileSync(file, ["fee", "555"], {
      cwd: work,
      env: { HOME: work, XDG_CONFIG_HOME: work },
      encoding: "utf8",
    }),
  );
  if (fee.sellerReceivesCents !== 483)
    throw new Error("Mac CLI smoke test failed");
  writeFileSync(file + ".sha256", `${sha256(file)}  ${binary}\n`);
  log(`Built and verified ${tag} in ${output}`);
}

type Asset = { id: number; name: string; digest: string | null; state: string };
type Release = {
  id: number;
  tag_name: string;
  draft: boolean;
  immutable: boolean;
  assets: Asset[];
};
export interface ReleaseStore {
  read(): Release;
  upload(temporaryNames: string[]): void;
  rename(id: number, name: string): void;
  remove(id: number): void;
}

function github(
  tag: string,
  ref: string,
  output: string,
  work: string,
): ReleaseStore {
  const api = (path: string, ...args: string[]) =>
    execFileSync(
      "gh",
      ["api", "--hostname", "github.com", `repos/${repo}/${path}`, ...args],
      { encoding: "utf8" },
    );
  function checkTag() {
    const remote = api(`git/ref/tags/${tag}`, "--jq", ".object.sha").trim();
    if (remote !== ref)
      throw new Error(`Local and GitHub tags differ for ${tag}`);
  }
  checkTag();
  return {
    read: () => JSON.parse(api(`releases/tags/${tag}`)),
    upload(temp) {
      const paths = temp.map((name, i) => {
        const path = join(work, name);
        linkSync(join(output, names[i]!), path);
        return path;
      });
      execFileSync(
        "gh",
        ["release", "upload", tag, ...paths, "-R", "github.com/" + repo],
        { stdio: "inherit" },
      );
      checkTag();
    },
    rename: (id, name) =>
      api(`releases/assets/${id}`, "-X", "PATCH", "-f", "name=" + name),
    remove: (id) => api(`releases/assets/${id}`, "-X", "DELETE"),
  };
}

function asset(assets: Asset[], name: string) {
  const found = assets.find((a) => a.name === name);
  if (!found || found.state !== "uploaded")
    throw new Error(`Missing or incomplete asset: ${name}`);
  return found;
}

// The binary and checksum have stable public names. GitHub has no atomic
// two-file replace, so keep the old assets by ID until both new files verify.
export function replaceMac(
  store: ReleaseStore,
  tag: string,
  digests: string[],
) {
  const release = store.read();
  if (release.tag_name !== tag || release.draft || release.immutable !== false)
    throw new Error(
      "Expected an existing, published, mutable release for " + tag,
    );
  const prefix = "smc-swap-" + randomUUID();
  if (release.assets.some((a) => a.name.startsWith("smc-swap-")))
    throw new Error("Another Mac upload is active or needs recovery");
  const files = names.map((name, i) => ({
    name,
    old: asset(release.assets, name),
    digest: digests[i],
    backup: `${prefix}-old-${i}`,
    temp: `${prefix}-new-${i}`,
  }));
  if (files.every((f) => f.old.digest === f.digest)) {
    log("Both Mac assets already match. No changes.");
    return;
  }
  const read = () => {
    const current = store.read();
    if (current.id !== release.id)
      throw new Error("Release changed during upload");
    return current.assets;
  };
  function clean(key: "temp" | "backup") {
    const assets = read();
    const extras = assets.filter((a) =>
      files.some(
        (f) => a.name === f[key] && (key === "temp" || a.id === f.old.id),
      ),
    );
    if (extras.length)
      log("Removing temporary assets " + extras.map((a) => a.name).join(", "));
    for (const extra of extras) store.remove(extra.id);
    if (read().some((a) => a.name.startsWith(prefix)))
      throw new Error(`Check leftover assets: ${prefix}`);
  }

  log(`Replacing ${repo} ${tag}: ${names.join(", ")} (transaction ${prefix})`);
  let staged: Asset[] = [];
  try {
    store.upload(files.map((f) => f.temp));
    const assets = read();
    if (
      assets.some(
        (a) => a.name.startsWith("smc-swap-") && !a.name.startsWith(prefix),
      )
    )
      throw new Error("Concurrent Mac upload detected");
    staged = files.map((f) => {
      const candidate = asset(assets, f.temp);
      if (
        candidate.digest !== f.digest ||
        asset(assets, f.name).id !== f.old.id
      )
        throw new Error(`Digest mismatch or concurrent change: ${f.name}`);
      return candidate;
    });
    for (const [i, f] of files.entries()) {
      store.rename(f.old.id, f.backup);
      store.rename(staged[i]!.id, f.name);
    }
    const published = read();
    for (const [i, f] of files.entries()) {
      const current = asset(published, f.name);
      if (current.id !== staged[i]!.id || current.digest !== f.digest)
        throw new Error("Final asset verification failed: " + f.name);
    }
  } catch (cause) {
    try {
      // A timed-out PATCH may have succeeded. Reconcile by ID before undoing it.
      const assets = read();
      for (const [i, f] of [...files.entries()].reverse()) {
        if (!assets.some((a) => a.id === f.old.id && a.name === f.backup))
          continue;
        if (assets.some((a) => a.id === staged[i]?.id && a.name === f.name))
          store.rename(staged[i]!.id, f.temp);
        store.rename(f.old.id, f.name);
      }
      const restored = read();
      if (files.some((f) => asset(restored, f.name).id !== f.old.id))
        throw new Error("Original asset IDs changed", { cause });
      clean("temp");
    } catch (recovery) {
      throw new AggregateError(
        [cause, recovery],
        `Check ${tag} manually before retrying. Preserve ${prefix} backups.`,
        { cause: recovery },
      );
    }
    throw new Error("Upload failed. Original Mac assets verified.", { cause });
  }
  // A cleanup failure must never roll back an already verified release.
  clean("backup");
  log(`Verified both Mac assets on ${tag}`);
}

function main() {
  if (process.argv[2] === "--help") {
    console.log(
      usage +
        "\nBuild locally by default. --upload replaces the existing Mac release binary and checksum.",
    );
    return;
  }
  const { tag, upload } = parseArgs(process.argv.slice(2));
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Run this command on an Apple Silicon Mac");
  const ref = execFileSync(
    "git",
    ["rev-parse", "--verify", "refs/tags/" + tag],
    { cwd: root, encoding: "utf8" },
  ).trim();
  const dist = join(root, "dist");
  mkdirSync(dist, { recursive: true });
  const output = mkdtempSync(join(dist, `mac-${tag}-`));
  const work = mkdtempSync(join(output, "build-"));
  try {
    const store = upload ? github(tag, ref, output, work) : undefined;
    build(tag, ref, work, output);
    if (store)
      replaceMac(
        store,
        tag,
        names.map((name) => "sha256:" + sha256(join(output, name))),
      );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) main();
