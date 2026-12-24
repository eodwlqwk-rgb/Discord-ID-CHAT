import test from "node:test";
import assert from "node:assert/strict";
import { clean, cleanupCommand, handleCleanup } from "../src/chat-cleanup";
import { ChannelType } from "discord.js";
const cutoff = Date.now() - 600000;
const id = (t: number) => String((BigInt(t) - 1420070400000n) << 22n);
function fixture() {
  const deleted: string[] = [];
  const rows = new Map();
  const channel: any = {
    id: "123",
    type: ChannelType.GuildText,
    guild: { members: { me: {} } },
    permissionsFor: () => ({ has: () => true }),
    client: {
      rest: {
        post: async (_: string, o: any) => deleted.push(...o.body.messages),
      },
    },
    messages: {
      fetch: async (o: any) =>
        o.message
          ? rows.get(o.message)
          : new Map(
              [...rows]
                .filter(([k]) => BigInt(k) < BigInt(o.before))
                .slice(0, 100),
            ),
    },
  };
  function add(t: number, pinned = false, bot = false) {
    const key = id(t);
    rows.set(key, {
      id: key,
      channelId: "123",
      createdTimestamp: t,
      pinned,
      deletable: true,
      author: { bot },
      delete: async () => deleted.push(key),
    });
    return key;
  }
  return { channel, deleted, add };
}
test("fixed seven choices", () => {
  const data: any = cleanupCommand.toJSON();
  assert.deepEqual(
    data.options[0].options[0].choices.map((x: any) => [x.name, x.value]),
    [
      ["10분", 10],
      ["60분", 60],
      ["300분", 300],
      ["하루", 1440],
      ["일주일", 10080],
      ["이주일", 20160],
      ["한달", 43200],
    ],
  );
});
test("strict cutoff, pins, bot, pagination and old messages", async () => {
  const { channel, deleted, add } = fixture();
  add(cutoff);
  add(cutoff + 1);
  add(cutoff - 1, true, true);
  const expected = Array.from({ length: 102 }, (_, k) =>
    add(cutoff - 2 - k, false, true),
  );
  expected.push(add(cutoff - 20 * 86400000));
  add(cutoff - 21 * 86400000, true);
  const stats = { deleted: 0, pinned: 0, skipped: 0 };
  await clean(channel, cutoff, stats);
  assert.deepEqual(deleted, expected);
  assert.deepEqual(stats, { deleted: 103, pinned: 2, skipped: 0 });
});
for (const mode of ["cancel", "timeout", "revoked", "confirm"]) {
  test(mode, async () => {
    const { channel, deleted, add } = fixture();
    add(cutoff - 1);
    const click: any = {
      user: { id: "u" },
      channelId: "123",
      guildId: "g",
      customId: mode === "cancel" ? "cancel:x" : "clean:x",
      memberPermissions: { has: () => mode !== "revoked" },
      update: async () => {},
      editReply: async () => {},
    };
    const message = {
      awaitMessageComponent: async ({ filter }: any) => {
        assert.equal(filter({ ...click, user: { id: "other" } }), false);
        assert.equal(filter(click), true);
        if (mode === "timeout") throw Error();
        return click;
      },
    };
    await handleCleanup({
      channel,
      user: click.user,
      guildId: "g",
      id: "x",
      createdTimestamp: cutoff + 600000,
      memberPermissions: { has: () => true },
      options: { getInteger: () => 10 },
      reply: async () => ({ resource: { message } }),
      editReply: async () => {},
    } as any);
    assert.equal(deleted.length, mode === "confirm" ? 1 : 0);
  });
}
