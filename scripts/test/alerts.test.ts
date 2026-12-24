import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandBuilders } from "../src/discord-bot-commands";
import { ChannelType } from "discord.js";

test("기존 명령어와 알림 태그", () => {
  const names = commandBuilders.map((c) => c.toJSON().name);
  assert.deepEqual(
    names.sort(),
    ["전달", "태그", "별명", "역할", "알림", "삭제"].sort(),
  );
});
test("채널 등록·중복 방지·재시도·재시작·테스트·삭제", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "idchat-"));
  process.env.DISCORD_BOT_DATA_DIR = dir;
  process.env.YOUTUBE_API_KEY = "dummy";
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacy = {
    version: 1,
    relayChannels: [{ tag: "keep" }],
    reactionRoleMappings: [],
    nicknamePanels: [],
  };
  await writeFile(join(dir, "store.json"), JSON.stringify(legacy));
  const { loadBotStore, readBotStore } = await import(
    "../src/discord-bot-store"
  );
  const { handleAlert, poll } = await import("../src/discord-alerts");
  await loadBotStore();
  const id = "a".repeat(32);
  let live: any = { status: "CLOSE" },
    calls = 0,
    fail = false;
  let videos = ["old"];
  const other = "b".repeat(32);
  let offline = true;
  const sent: any[] = [];
  process.env.CHZZK_CLIENT_ID = "dummy";
  process.env.CHZZK_CLIENT_SECRET = "test";
  t.mock.method(globalThis, "fetch", async (raw: string, opts: any) => {
    const u = new URL(raw);
    if (raw.includes("chzzk")) {
      assert.equal(u.hostname, "openapi.chzzk.naver.com");
      assert.equal(opts.headers["Client-Secret"], "test");
      if (u.pathname.endsWith("/channels"))
        return Response.json({
          content: {
            data: [
              {
                channelId: u.searchParams.get("channelIds"),
                channelName: "name",
              },
            ],
          },
        });
      calls++;
      const data =
        live.status === "OPEN"
          ? [{ ...live, channelId: live.channel?.channelId || id }]
          : [];
      if (!offline && !u.searchParams.has("next"))
        return Response.json({ content: { data: [], page: { next: "a+b" } } });
      if (!offline) {
        assert.equal(u.searchParams.get("next"), "a+b");
        data.unshift({ ...live, channelId: other, liveTitle: "second" });
      }
      return Response.json({ content: { data } });
    }
    assert.equal(opts.headers, undefined);
    if (u.pathname.endsWith("/channels"))
      return Response.json({
        items: [
          {
            id: "yt",
            snippet: { title: "YT" },
            contentDetails: { relatedPlaylists: { uploads: "UU" } },
          },
        ],
      });
    if (u.pathname.endsWith("/playlistItems"))
      return Response.json({
        items: videos.map((videoId) => ({ contentDetails: { videoId } })),
      });
    return Response.json({
      items: videos.map((id) => ({
        id,
        status: { privacyStatus: "public" },
        snippet: {
          title: id,
          channelId: "yt",
          liveBroadcastContent: id === "future" ? "upcoming" : "none",
          publishedAt: new Date(Date.now() + 1000).toISOString(),
        },
      })),
    });
  });
  const channel = (id: string) => ({
    type: ChannelType.GuildText,
    guildId: "g",
    guild: { members: { me: {} } },
    permissionsFor: () => ({ has: () => true }),
    send: async (p: any) => {
      if (fail) throw Error();
      sent.push([id, p]);
    },
  });
  const client: any = {
    isReady: () => true,
    channels: {
      cache: new Map([
        ["1", channel("1")],
        ["2", channel("2")],
      ]),
    },
  };
  async function run(
    channelId: string,
    태그: string,
    링크?: string,
    작업?: string,
    admin = true,
  ) {
    let result = "";
    const opts: any = { 태그, 링크, 작업 };
    await handleAlert({
      client,
      channelId,
      guildId: "g",
      memberPermissions: { has: () => admin },
      options: { getString: (k: string) => opts[k] },
      deferReply: async () => {},
      editReply: async (m: any) => {
        result = m.content;
      },
    } as any);
    return result;
  }
  const ch = "치지직",
    yt = "유튜브",
    url = "https://chzzk.naver.com/" + id;
  assert.match(await run("1", ch, url, undefined, false), /❌/);
  assert.match(await run("1", yt, url), /❌/);
  assert.match(await run("1", ch, url), /✅/);
  assert.match(await run("1", ch, url), /❌/);
  assert.match(await run("2", ch, url), /✅/);
  assert.match(await run("1", yt, "https://youtube.com/@example"), /✅/);
  const before = await readBotStore();
  assert.match(await run("1", ch, undefined, "테스트"), /✅/);
  assert.deepEqual(sent.pop()[1].allowedMentions.parse, []);
  assert.deepEqual(await readBotStore(), before);
  live = {
    status: "OPEN",
    liveId: 1,
    liveTitle: "hello @here",
    openDate: new Date(Date.now() + 1000).toISOString(),
  };
  fail = true;
  calls = 0;
  await poll(client, ch, () => {});
  assert.equal(calls, 1);
  assert.equal(sent.length, 0);
  await loadBotStore();
  fail = false;
  await poll(client, ch, () => {});
  await poll(client, ch, () => {});
  assert.equal(sent.length, 2);
  assert.ok(!sent[0][1].content.includes("@here"));
  assert.deepEqual(sent[0][1].allowedMentions.parse, ["everyone"]);
  assert.match(await run("1", ch, undefined, "삭제"), /✅/);
  live.liveId = 2;
  await poll(client, ch, () => {});
  assert.equal(sent.length, 3);
  assert.equal(sent[2][0], "2");
  videos = ["a", "b", "future", "old"];
  await poll(client, yt, () => {});
  await loadBotStore();
  await poll(client, yt, () => {});
  assert.equal(sent.length, 5);
  for (const [, message] of sent.slice(3)) {
    assert.equal(message.content, "@everyone");
    assert.deepEqual(message.allowedMentions.parse, ["everyone"]);
    assert.ok(["a", "b"].includes(message.embeds[0].toJSON().title));
  }
  assert.match(await run("1", yt, undefined, "테스트"), /✅/);
  const preview = sent.pop()[1];
  assert.equal(preview.content, "@everyone");
  assert.deepEqual(preview.allowedMentions.parse, []);
  assert.ok(preview.embeds[0].toJSON().title);
  assert.deepEqual((await readBotStore()).relayChannels, legacy.relayChannels);

  assert.deepEqual(
    sent.slice(3).map((x) => x[0]),
    ["1", "1"],
  );
  const second = "https://chzzk.naver.com/live/" + other;
  assert.match(await run("1", ch, second), /✅/);
  calls = 0;
  assert.match(await run("1", ch, undefined, "테스트"), /✅/);
  assert.equal(calls, 1);
  assert.equal(sent.pop()[0], "1");
  offline = false;
  live.openDate = new Date(Date.now() + 5000).toISOString();
  await poll(client, ch, () => {});
  assert.equal(sent.length, 6);
  assert.equal(sent[5][0], "1");
  assert.equal(sent[5][1].content, "@everyone second");
  live.channel = { channelId: other };
  live.liveId = 3;
  const warnings: string[] = [];
  await poll(client, ch, (m) => warnings.push(m));
  assert.deepEqual(warnings, []);
  assert.equal(sent.length, 7);
  assert.equal(sent[6][0], "1");
});
