import { expect, test } from "bun:test";
import {
  parseArgs,
  replaceMac,
  type ReleaseStore,
} from "../scripts/release-mac";

const tag = "v0.1.17";
const binary = "steam-market-darwin-arm64";
const names = [binary, binary + ".sha256", "steam-market-linux-arm64"];
const digests = ["sha256:binary", "sha256:checksum"];

function mockRelease() {
  const release = {
    id: 100,
    tag_name: tag,
    draft: false,
    immutable: false,
    assets: names.map((name, id) => ({
      name,
      id,
      state: "uploaded",
      digest: "sha256:old" + id,
    })),
  };
  const original = structuredClone(release);
  const store: ReleaseStore = {
    read: () => structuredClone(release),
    upload(temp) {
      temp.forEach((name, i) =>
        release.assets.push({
          name,
          id: 10 + i,
          state: "uploaded",
          digest: digests[i]!,
        }),
      );
    },
    rename(id, name) {
      if (release.assets.some((a) => a.name === name))
        throw new Error("Name in use");
      release.assets.find((a) => a.id === id)!.name = name;
    },
    remove(id) {
      release.assets = release.assets.filter((a) => a.id !== id);
    },
  };
  return { store, release, original };
}

test("Mac release defaults to local output and requires an explicit tag and upload flag", () => {
  expect(parseArgs([tag])).toEqual({ tag, upload: false });
  expect(parseArgs([tag, "--upload"])).toEqual({ tag, upload: true });
  for (const args of [
    [],
    ["main"],
    ["--upload"],
    [tag, "--clobber"],
    [tag, "--upload", "other"],
  ])
    expect(() => parseArgs(args)).toThrow("Usage");
});

test("Mac swap keeps both canonical names and all unrelated release assets", () => {
  const { store, release, original } = mockRelease();
  replaceMac(store, tag, digests);
  expect(release.assets).toHaveLength(3);
  expect(release.assets).toContainEqual(original.assets[2]!);
  for (const [i, digest] of digests.entries())
    expect(release.assets.find((a) => a.name === names[i])?.digest).toBe(
      digest,
    );
  store.upload = () => {
    throw new Error("Must not upload matching assets");
  };
  replaceMac(store, tag, digests);
});

test("wrong, draft, immutable, incomplete or interrupted releases cannot be overwritten", () => {
  for (const property of [
    { tag_name: "v1.0.0" },
    { draft: true },
    { immutable: true },
    { assets: [] },
    { assets: [{ name: "smc-swap-unfinished" }] },
  ]) {
    const { store, release } = mockRelease();
    Object.assign(release, property);
    const snapshot = store.read();
    expect(() => replaceMac(store, tag, digests)).toThrow();
    expect(store.read()).toEqual(snapshot);
  }
});

test("partial upload and digest mismatch never displace existing downloads", () => {
  for (const partial of [true, false]) {
    const { store, release, original } = mockRelease();
    const upload = store.upload;
    store.upload = (names) => {
      if (partial) {
        upload(names.slice(0, 1));
        throw new Error("Upload failed");
      }
      upload(names);
      release.assets.at(-1)!.digest = "wrong";
    };
    store.rename = () => {
      throw new Error("Unexpected rename");
    };
    expect(() => replaceMac(store, tag, digests)).toThrow(
      "Original Mac assets verified",
    );
    expect(release).toEqual(original);
  }
});

test("each failed rename, including a lost response after a successful PATCH, rolls back the pair", () => {
  for (const failAt of [1, 2, 3, 4]) {
    for (const lostResponse of [true, false]) {
      const { store, release, original } = mockRelease();
      let n = 0;
      const rename = store.rename;
      store.rename = (id, name) => {
        if (++n !== failAt) return rename(id, name);
        if (lostResponse) rename(id, name);
        throw new Error("Network failure");
      };
      expect(() => replaceMac(store, tag, digests)).toThrow(
        "Original Mac assets verified",
      );
      expect(release).toEqual(original);
    }
  }
});

test("interrupted recovery keeps backups and prevents another swap", () => {
  const { store, release, original } = mockRelease();
  const rename = store.rename;
  store.rename = (id, name) => {
    if (name === binary) throw new Error("Offline");
    rename(id, name);
  };
  expect(() => replaceMac(store, tag, digests)).toThrow("Preserve");
  expect(
    release.assets.find((a) => a.id === original.assets[0]!.id)?.name,
  ).toContain("-old-0");
  expect(() => replaceMac(store, tag, digests)).toThrow("needs recovery");
});
