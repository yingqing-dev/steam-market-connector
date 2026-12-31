import { expect, test } from "bun:test";
import { PublicSteamClient } from "../src/steam/public-client";

test("PublicSteamClient parses game details, featured specials, and player count", async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("appdetails")) {
      return new Response(
        JSON.stringify({
          "413150": {
            success: true,
            data: {
              name: "Stardew Valley",
              is_free: false,
              developers: ["ConcernedApe"],
              publishers: ["ConcernedApe"],
              release_date: { date: "2016 年 2 月 27 日" },
              price_overview: {
                currency: "CNY",
                initial: 4800,
                final: 2880,
                discount_percent: 40,
                final_formatted: "¥ 28.80",
              },
              supported_languages:
                "简体中文<br>English<br>* 语言支持可能有所不同",
              controller_support: "full",
              pc_requirements: {
                minimum:
                  "<ul><li>需要 64 位处理器</li><li>内存: 2 GB RAM</li></ul>",
              },
            },
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes("featuredcategories")) {
      return new Response(
        JSON.stringify({
          specials: {
            items: [
              {
                id: 413150,
                name: "Stardew Valley",
                discount_percent: 40,
                currency: "CNY",
                final_price: 2880,
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes("GetNumberOfCurrentPlayers")) {
      return new Response(
        JSON.stringify({ response: { player_count: 987654, result: 1 } }),
        {
          status: 200,
        },
      );
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;

  const client = new PublicSteamClient(mockFetch);
  const details = await client.getGameDetails(413150);
  expect(details).toMatchObject({
    appId: 413150,
    name: "Stardew Valley",
    discountPercent: 40,
    finalCents: 2880,
    priceFormatted: "¥ 28.80",
    developers: ["ConcernedApe"],
    simplifiedChinese: true,
    controllerSupport: "full",
    minimumRequirements: "需要 64 位处理器 内存: 2 GB RAM",
  });

  const featured = await client.getFeatured({ category: "specials" });
  expect(featured).toEqual([
    {
      id: 413150,
      name: "Stardew Valley",
      discountPercent: 40,
      currency: "CNY",
      finalCents: 2880,
      priceFormatted: "¥28.80",
    },
  ]);

  const players = await client.getPlayerCount(730);
  expect(players).toEqual({ appId: 730, playerCount: 987654 });
});
