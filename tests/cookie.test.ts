import { expect, test } from "bun:test";
import {
  completeSessionId,
  parseCommunitySession,
  sessionIdFromCookie,
} from "../src/steam/cookie";

const id = "76561199123456789";
const login = id + "%7C%7Cfixture-secret";
const both = "steamLoginSecure=" + login + "; sessionid=fixture-csrf";

test("only the Steam Community session cookies are retained", () => {
  expect(parseCommunitySession("Cookie: other=a; " + both + "; foo=bar")).toEqual({
    steamId: id,
    cookie: both,
  });
  expect(parseCommunitySession("steamLoginSecure=" + login)).toEqual({
    steamId: id,
    cookie: "steamLoginSecure=" + login,
  });
  for (const bad of ["", "sessionid=x", both + ";sessionid=extra", both + "\r\nX: injected"])
    expect(() => parseCommunitySession(bad)).toThrow();
});

test("a steamLoginSecure-only session can complete sessionid server-side", async () => {
  let calls = 0;
  const http = (async (url: string, init: RequestInit) => {
    calls++;
    expect(url).toBe("https://steamcommunity.com/");
    expect(new Headers(init.headers).get("cookie")).toBe("steamLoginSecure=" + login);
    return new Response("ok", {
      status: 200,
      headers: { "set-cookie": "sessionid=fresh-csrf; Path=/" },
    });
  }) as unknown as typeof fetch;
  const identity = await completeSessionId(
    { steamId: id, cookie: "steamLoginSecure=" + login },
    http,
  );
  expect(calls).toBe(1);
  expect(sessionIdFromCookie(identity.cookie)).toBe("fresh-csrf");
});

test("an existing sessionid does not trigger a request", async () => {
  const http = (async () => {
    throw Error("should not be called");
  }) as unknown as typeof fetch;
  const identity = await completeSessionId(
    { steamId: id, cookie: both },
    http,
  );
  expect(identity.cookie).toBe(both);
});

test("Steam not issuing sessionid is an error", async () => {
  const http = (async () =>
    new Response("", { status: 302, headers: { location: "/login" } })) as unknown as typeof fetch;
  await expect(
    completeSessionId({ steamId: id, cookie: "steamLoginSecure=" + login }, http),
  ).rejects.toThrow("community session");
});
