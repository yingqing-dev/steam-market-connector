#!/usr/bin/env bun
process.umask(0o077);
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfig } from "../src/config";
import { openDatabase } from "../src/storage/database";
import { UserStore, normalizeScopes } from "../src/auth/users";

const argv = process.argv.slice(2);
function parse(args: string[]) {
  const options: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--force") options.force = true;
    else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const value = args[++i];
      if (value === undefined) throw new Error("Missing value for --" + key);
      options[key] = value;
    } else positional.push(arg);
  }
  return { options, positional };
}
function tokenFile(path: string, token: string, force: boolean) {
  if (existsSync(path) && !force)
    throw new Error(
      "Refusing to overwrite existing token file without --force: " + path,
    );
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, token + "\n", { mode: 0o600 });
}
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { options, positional } = parse(argv);
const help = `steam-market-mcp admin

  bun run admin -- user create --name <name> [--steam-id <id>] [--scope read,trade] [--token-label <label>] [--token-out <path>] [--force]
  bun run admin -- user list
  bun run admin -- token create --user <id> [--scope read,trade] [--label <label>] [--token-out <path>] [--force]
  bun run admin -- token list --user <id>
  bun run admin -- token revoke <token-id>
  bun run admin -- user link-steam <user-id> --steam-id <id>
  bun run admin -- user unlink-steam <user-id>
`;
if (!positional.length || positional[0] === "help") {
  console.log(help);
  process.exit(0);
}

const config = loadConfig();
const db = openDatabase(config.dbPath);
const users = new UserStore(db);

function emit(result: unknown) {
  console.log(JSON.stringify(result, null, 2));
}

if (positional[0] === "user" && positional[1] === "create") {
  const o = options as Record<string, string | undefined> & { force?: boolean };
  if (!o.name) fail("--name is required");
  const scopes = normalizeScopes(o.scope);
  const user = users.createUser({ name: o.name, steamId: o["steam-id"] });
  const token = users.createToken(user.id, {
    scopes,
    label: o["token-label"],
  });
  const result: Record<string, unknown> = {
    user,
    tokenId: token.tokenId,
    scopes: token.scopes,
  };
  if (o["token-out"]) {
    tokenFile(o["token-out"], token.token, !!o.force);
    result.tokenPath = o["token-out"];
  } else {
    result.token = token.token;
  }
  emit(result);
} else if (positional[0] === "user" && positional[1] === "list") {
  emit(users.listUsers());
} else if (positional[0] === "user" && positional[1] === "link-steam") {
  const id = positional[2] ?? fail("user id is required");
  const steamId = options["steam-id"];
  if (typeof steamId !== "string") fail("--steam-id is required");
  users.bindSteamId(id, steamId);
  emit(users.getUser(id));
} else if (positional[0] === "user" && positional[1] === "unlink-steam") {
  const id = positional[2] ?? fail("user id is required");
  users.unlinkSteamId(id);
  emit({ id, steamId: null });
} else if (positional[0] === "token" && positional[1] === "create") {
  const o = options as Record<string, string | undefined> & { force?: boolean };
  if (!o.user) fail("--user is required");
  const scopes = normalizeScopes(o.scope);
  const token = users.createToken(o.user, { scopes, label: o.label });
  const result: Record<string, unknown> = {
    userId: o.user,
    tokenId: token.tokenId,
    scopes: token.scopes,
  };
  if (o["token-out"]) {
    tokenFile(o["token-out"], token.token, !!o.force);
    result.tokenPath = o["token-out"];
  } else {
    result.token = token.token;
  }
  emit(result);
} else if (positional[0] === "token" && positional[1] === "list") {
  const userId = options.user;
  if (typeof userId !== "string") fail("--user is required");
  emit(users.listTokens(userId));
} else if (positional[0] === "token" && positional[1] === "revoke") {
  const id = positional[2] ?? fail("token id is required");
  emit({ id, revoked: users.revokeToken(id) });
} else {
  fail("Unknown command. Run with help.");
}
