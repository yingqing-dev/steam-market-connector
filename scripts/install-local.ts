#!/usr/bin/env bun
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CMD = "steam-market";
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliSource = join(repoRoot, "src", "cli.ts");
const skillSource = join(repoRoot, "skills", "steam-market-connector");
const skillsRoot = join(homedir(), ".agents", "skills");
const skillTarget = join(skillsRoot, "steam-market-connector");

let binDir = join(homedir(), ".local", "bin");
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "--dir") {
    const next = args[++i];
    if (!next) throw new Error("Expected directory after --dir");
    binDir = resolve(next);
  } else if (arg.startsWith("--dir=")) {
    binDir = resolve(arg.slice("--dir=".length));
  } else {
    throw new Error("Usage: bun run link [--dir DIR]");
  }
}

// 1. Install single CLI entrypoint at ~/.local/bin/steam-market (symlink to src/cli.ts).
mkdirSync(binDir, { recursive: true });
const cliTarget = join(
  binDir,
  CMD + (process.platform === "win32" ? ".exe" : ""),
);
chmodSync(cliSource, 0o755);

const existingBin = lstatSync(cliTarget, { throwIfNoEntry: false });
if (existingBin) {
  if (!existingBin.isSymbolicLink()) {
    throw new Error(`Refusing to overwrite non-symlink command: ${cliTarget}`);
  }
  unlinkSync(cliTarget);
}
symlinkSync(cliSource, cliTarget);
if (process.platform !== "win32" && realpathSync(cliTarget) !== cliSource) {
  throw new Error(`Unexpected link target for ${cliTarget}`);
}
console.log(`Linked CLI: ${cliTarget} -> ${cliSource}`);

// 2. Remove stale ~/.bun/bin/steam-market entry if present.
const legacyBunBin = join(homedir(), ".bun", "bin", CMD);
const legacy = lstatSync(legacyBunBin, { throwIfNoEntry: false });
if (legacy && legacyBunBin !== cliTarget) {
  if (legacy.isSymbolicLink() || legacy.isFile()) {
    unlinkSync(legacyBunBin);
    console.log(`Removed stale entry: ${legacyBunBin}`);
  }
}

// 3. Keep ~/.agents/skills/steam-market-connector symlinked to this checkout.
mkdirSync(skillsRoot, { recursive: true });
let skillAlreadyLinked = false;
try {
  const st = lstatSync(skillTarget);
  if (st.isSymbolicLink()) {
    const current = readlinkSync(skillTarget);
    if (current === skillSource) {
      console.log(`Skill symlink already points to ${skillSource}`);
      skillAlreadyLinked = true;
    } else {
      rmSync(skillTarget);
    }
  } else {
    throw new Error(
      `${skillTarget} exists and is not a symlink. Move or remove it manually before running bun run link.`,
    );
  }
} catch (e: unknown) {
  if ((e as { code?: string })?.code !== "ENOENT") throw e;
}

if (!skillAlreadyLinked) {
  const linkType = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(skillSource, skillTarget, linkType);
  console.log(`Linked skill: ${skillTarget} -> ${skillSource} (${linkType})`);
}

// 4. Warn on PATH duplicates or mismatch (never modify shell rc files).
if (process.platform !== "win32") {
  const which = Bun.spawnSync(["which", "-a", CMD]);
  const paths =
    which.exitCode === 0
      ? which.stdout
          .toString()
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  if (paths.length > 1) {
    console.warn(
      `WARNING: multiple ${CMD} entries found in PATH: ${paths.join(", ")}`,
    );
  } else if (paths.length === 1 && paths[0] !== cliTarget) {
    console.warn(
      `WARNING: PATH currently resolves to ${paths[0]} instead of ${cliTarget}`,
    );
  } else if (!paths.length) {
    console.warn(
      `WARNING: ${binDir} is not in PATH; add it manually without editing rc files automatically`,
    );
  }
  console.log(`CLI ${cliTarget} PATH ${paths[0] ?? "missing"}`);
} else {
  console.log(`CLI ${cliTarget} PATH ${Bun.which(CMD) ?? "missing"}`);
}
