#!/usr/bin/env bun
import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillSource = join(repoRoot, "skills", "steam-market-connector");
const skillsRoot = join(homedir(), ".agents", "skills");
const skillTarget = join(skillsRoot, "steam-market-connector");

// 1. Register global `steam-market` CLI binary via `bun link` (keeps zero mise overhead).
const link = Bun.spawnSync(["bun", "link"], {
  cwd: repoRoot,
  stdout: "inherit",
  stderr: "inherit",
});
if (link.exitCode !== 0) {
  process.exit(link.exitCode);
}

// 2. Keep ~/.agents/skills/steam-market-connector symlinked to this checkout.
mkdirSync(skillsRoot, { recursive: true });
try {
  const st = lstatSync(skillTarget);
  if (st.isSymbolicLink()) {
    const current = readlinkSync(skillTarget);
    if (current === skillSource) {
      console.log(`Skill symlink already points to ${skillSource}`);
      process.exit(0);
    }
    rmSync(skillTarget);
  } else {
    throw new Error(
      `${skillTarget} exists and is not a symlink. Move or remove it manually before running bun run link.`,
    );
  }
} catch (e: unknown) {
  if ((e as { code?: string })?.code !== "ENOENT") throw e;
}

const linkType = process.platform === "win32" ? "junction" : "dir";
symlinkSync(skillSource, skillTarget, linkType);
console.log(`Linked skill: ${skillTarget} -> ${skillSource} (${linkType})`);
