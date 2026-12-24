import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits as P,
  type Client,
  type ChatInputCommandInteraction,
} from "discord.js";
import { createHash, randomUUID } from "node:crypto";
import { readBotStore, updateBotStore } from "./discord-bot-store";
import {
  latest,
  broadcasts,
  resolveSource,
  InputError,
  type Subscription,
  type Notice,
  type Tag,
} from "./alert-sources";

function image(value?: string) {
  if (
    value &&
    URL.canParse(value) &&
    value.startsWith("https://") &&
    value.length <= 2048
  )
    return value;
  return undefined;
}
export function payload(sub: Subscription, n: Notice, test = false) {
  const s = sub.source;
  const yt = s.tag === "유튜브";
  const title = n.title
    .replace(/[\r\n]+/g, " ")
    .replaceAll("@", "@\u200b")
    .slice(0, 256);
  const embed = new EmbedBuilder()
    .setColor(yt ? 0xff0000 : 0x00ffa3)
    .setAuthor({ name: s.name.slice(0, 256), iconURL: image(s.icon) })
    .setTitle(title)
    .setURL(n.url)
    .setTimestamp(n.time)
    .setFooter({ text: yt ? "YouTube" : "CHZZK" });
  const thumb = image(n.image);
  if (thumb) embed.setImage(thumb);
  return {
    content: yt ? "@everyone" : "@everyone " + (test ? "[테스트] " : "") + title,
    embeds: [embed],
    allowedMentions: { parse: test ? [] : ["everyone" as const] },
    ...(test
      ? {}
      : {
          nonce: createHash("sha256")
            .update(sub.uid + ":" + n.id)
            .digest("hex")
            .slice(0, 24),
          enforceNonce: true,
        }),
  };
}

function target(client: Client, guild: string, id: string) {
  const c = client.channels.cache.get(id);
  if (
    !c ||
    (c.type !== ChannelType.GuildText &&
      c.type !== ChannelType.GuildAnnouncement) ||
    c.guildId !== guild
  )
    throw new InputError("서버의 텍스트 또는 공지 채널에서 사용해 주세요.");
  if (
    !c.guild.members.me ||
    !c
      .permissionsFor(c.guild.members.me)
      ?.has([P.ViewChannel, P.SendMessages, P.EmbedLinks, P.MentionEveryone])
  )
    throw new InputError(
      "봇의 채널 보기, 메시지 보내기, 링크 임베드, @everyone 멘션 권한을 확인해 주세요.",
    );
  return c;
}
export async function handleAlert(i: ChatInputCommandInteraction) {
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const guild = i.guildId,
    channel = i.channelId;
  const tag = i.options.getString("태그", true) as Tag;
  const link = i.options.getString("링크");
  const action = i.options.getString("작업");
  async function run() {
    if (!guild || !channel || !i.memberPermissions?.has(P.Administrator))
      throw new InputError("서버 관리자만 사용할 수 있습니다.");
    if (!!link === !!action)
      throw new InputError("등록할 링크 또는 작업 중 하나만 입력해 주세요.");
    const matches = (a: Subscription) =>
      a.guild === guild && a.channel === channel && a.source.tag === tag;
    const sub = (await readBotStore()).alerts.find(matches);
    const missing = new InputError("해당 태그에 등록된 알림이 없습니다.");
    if (action && !sub) throw missing;
    if (action === "삭제") {
      await updateBotStore((d) => {
        if (!d.alerts.some((a) => a.uid === sub!.uid)) throw missing;
        d.alerts = d.alerts.filter((a) => a.uid !== sub!.uid);
      });
      return tag + " 알림이 삭제되었습니다.";
    }
    const c = target(i.client, guild, channel);
    if (action === "테스트" && sub) {
      const items = await latest(sub.source);
      const yt = tag === "유튜브";
      const n = items.at(-1) ?? {
        id: "test",
        title: sub.source.name + (yt ? " 영상 테스트" : " 방송 테스트"),
        time: Date.now(),
        url:
          (yt
            ? "https://www.youtube.com/channel/"
            : "https://chzzk.naver.com/") + sub.source.id,
      };
      if (!(await readBotStore()).alerts.some((a) => a.uid === sub.uid))
        throw missing;
      await c.send(payload(sub, n, true));
      return "알림 테스트가 정상적으로 완료되었습니다.";
    }
    const duplicate = new InputError("이미 등록된 알림 태그입니다.");
    if (sub) throw duplicate;
    const source = await resolveSource(tag, link!);
    const since = Date.now();
    // CHZZK openDate filters out sessions already running at registration.
    const items = tag === "치지직" ? [] : await latest(source);
    await updateBotStore((d) => {
      if (d.alerts.some(matches)) throw duplicate;
      d.alerts.push({
        uid: randomUUID(),
        guild,
        channel,
        source,
        since,
        seen: items.map((n) => n.id),
        pending: [],
      });
    });
    return (
      tag + " 알림이 등록되었습니다. " + source.name + " → <#" + channel + ">"
    );
  }
  const message = await run().then(
    (s) => "✅ " + s,
    (e: unknown) =>
      "❌ " +
      (e instanceof InputError
        ? e.message
        : "외부 플랫폼 조회 또는 알림 처리에 실패했습니다. 봇 권한과 API 설정을 확인해 주세요."),
  );
  await i.editReply({ content: message, allowedMentions: { parse: [] } });
}

export function enqueue(a: Subscription, items: Notice[]) {
  const known = new Set([...a.seen, ...a.pending.map((n) => n.id)]);
  for (const n of items)
    if (n.time >= a.since && !known.has(n.id)) {
      a.pending.push(n);
      known.add(n.id);
    }
}
export async function poll(
  client: Client,
  tag: Tag,
  warn: (msg: string) => void,
) {
  const groups = new Map<string, Subscription[]>();
  for (const a of (await readBotStore()).alerts)
    if (a.source.tag === tag) {
      const list = groups.get(a.source.id) ?? [];
      list.push(a);
      groups.set(a.source.id, list);
    }
  async function* batches(): AsyncGenerator<
    [Subscription[], Notice[] | undefined]
  > {
    if (tag === "치지직") {
      try {
        for await (const { id, item } of broadcasts(groups.keys())) {
          if (!client.isReady()) return;
          yield [groups.get(id)!, [item]];
          groups.delete(id);
        }
      } catch (e) {
        warn(e instanceof InputError ? e.message : "치지직 목록 조회 실패");
      }
      // Still retry queued sends when offline or the feed is unavailable.
      for (const group of groups.values())
        if (group.some((a) => a.pending.length)) yield [group, []];
    } else for (const group of groups.values()) yield [group, undefined];
  }
  for await (const [group, live] of batches()) {
    const registrations = new Map(group.map((a) => [a.uid, a]));
    const belongs = (a: Subscription) => {
      const original = registrations.get(a.uid);
      return (
        original &&
        a.channel === original.channel &&
        a.guild === original.guild &&
        a.source.tag === tag &&
        a.source.id === group[0].source.id
      );
    };
    try {
      const items =
        live ??
        (await latest(
          group[0].source,
          Math.min(...group.map((a) => a.scanFrom ?? a.since)),
        ));
      if (
        items.some((n) =>
          group.some(
            (a) =>
              n.time >= a.since &&
              !a.seen.includes(n.id) &&
              !a.pending.some((p) => p.id === n.id),
          ),
        )
      ) {
        await updateBotStore((d) => {
          for (const a of d.alerts) if (belongs(a)) enqueue(a, items);
        });
      }
    } catch (error) {
      warn(error instanceof InputError ? error.message : tag + " 조회 실패");
    }
    for (const uid of registrations.keys()) {
      while (client.isReady()) {
        const a = (await readBotStore()).alerts.find((s) => s.uid === uid);
        const n = a?.pending[0];
        if (!a || !n || !belongs(a)) break;
        try {
          await target(client, a.guild, a.channel).send(payload(a, n));
          await updateBotStore((d) => {
            const current = d.alerts.find((s) => s.uid === uid);
            if (current?.pending[0]?.id === n.id) {
              current.pending.shift();
              current.seen.push(n.id);
              current.scanFrom = Math.max(
                current.scanFrom ?? current.since,
                n.time - 86400000,
              );
            }
          });
        } catch {
          warn(tag + " 전송 실패, 다음 주기에 재시도: " + a.channel);
          break;
        }
      }
    }
  }
}
export function monitor(client: Client, warn: (msg: string) => void) {
  let stopped = false;
  const timers = new Map<Tag, NodeJS.Timeout>();
  async function tick(tag: Tag, seconds: number) {
    try {
      if (client.isReady()) await poll(client, tag, warn);
    } catch {
      warn(tag + " 알림 처리 실패");
    }
    if (!stopped)
      timers.set(
        tag,
        setTimeout(() => void tick(tag, seconds), seconds * 1000),
      );
  }
  void tick(
    "유튜브",
    Math.max(30, Number(process.env.YOUTUBE_POLL_SECONDS) || 60),
  );
  void tick(
    "치지직",
    Math.max(15, Number(process.env.CHZZK_POLL_SECONDS) || 30),
  );
  return () => {
    stopped = true;
    for (const t of timers.values()) clearTimeout(t);
  };
}
