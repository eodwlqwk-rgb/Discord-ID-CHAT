import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Routes,
  MessageFlags,
  PermissionFlagsBits as P,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type TextChannel,
  type NewsChannel,
} from "discord.js";
export const periods = new Map([
  [10, "10분"],
  [60, "60분"],
  [300, "300분"],
  [1440, "하루"],
  [10080, "일주일"],
  [20160, "이주일"],
  [43200, "한달"],
] as const);
export const cleanupCommand = new SlashCommandBuilder()
  .setName("삭제")
  .setDescription("현재 채널의 이전 메시지를 한 번 삭제합니다.")
  .setDefaultMemberPermissions(P.Administrator)
  .addSubcommand((s) =>
    s
      .setName("채팅")
      .setDescription("선택 기간보다 오래된 고정되지 않은 메시지를 삭제합니다.")
      .addIntegerOption((o) =>
        o
          .setName("기간")
          .setDescription("남겨 둘 최근 채팅 기간")
          .setRequired(true)
          .addChoices(
            ...Array.from(periods, ([value, name]) => ({ name, value })),
          ),
      ),
  );
type Channel = TextChannel | NewsChannel;
const active = new Set<string>();
const reports = new Map<string, string>();
const required = [P.ViewChannel, P.ReadMessageHistory, P.ManageMessages];
function permitted(channel: Channel) {
  return (
    channel.guild.members.me &&
    channel.permissionsFor(channel.guild.members.me)?.has(required)
  );
}
export async function clean(
  channel: Channel,
  cutoff: number,
  stats: { deleted: number; pinned: number; skipped: number },
) {
  // First possible snowflake at the cutoff. Discord's before cursor is exclusive.
  let before = ((BigInt(cutoff) - 1420070400000n) << 22n).toString();
  for (;;) {
    if (!permitted(channel)) throw new Error("permissions");
    const page = await channel.messages.fetch({
      before,
      limit: 100,
      cache: false,
    });
    if (!page.size) return;
    const prior = before;
    const recent: string[] = [];
    const old: string[] = [];
    for (const m of page.values()) {
      if (m.channelId !== channel.id || BigInt(m.id) >= BigInt(prior))
        throw new Error("cursor");
      if (BigInt(m.id) < BigInt(before)) before = m.id;
      if (m.pinned) {
        stats.pinned++;
        continue;
      }
      if (m.pinned !== false || !m.deletable || m.createdTimestamp >= cutoff) {
        stats.skipped++;
        continue;
      }
      (m.createdTimestamp > Date.now() - 14 * 86400000 + 60000
        ? recent
        : old
      ).push(m.id);
    }
    if (recent.length > 1) {
      await channel.client.rest.post(Routes.channelBulkDelete(channel.id), {
        body: { messages: recent },
      });
      stats.deleted += recent.length;
    } else old.push(...recent);
    for (const id of old) {
      try {
        const m = await channel.messages.fetch({
          message: id,
          force: true,
          cache: false,
        });
        if (
          m.channelId !== channel.id ||
          m.createdTimestamp >= cutoff ||
          !m.deletable ||
          m.pinned !== false
        ) {
          if (m.pinned) stats.pinned++;
          else stats.skipped++;
          continue;
        }
        await m.delete();
        stats.deleted++;
      } catch (e) {
        if ((e as { code?: number }).code !== 10008) throw e;
        stats.skipped++;
      }
    }
    if (page.size < 100) return;
  }
}
export async function handleCleanup(i: ChatInputCommandInteraction) {
  const channel = i.channel;
  const minutes = i.options.getInteger("기간", true);
  const label = (periods as ReadonlyMap<number, string>).get(minutes);
  const privateReply = (content: string) =>
    i.reply({ content, flags: MessageFlags.Ephemeral });
  if (
    !label ||
    !i.memberPermissions?.has(P.Administrator) ||
    !channel ||
    (channel.type !== ChannelType.GuildText &&
      channel.type !== ChannelType.GuildAnnouncement)
  ) {
    await privateReply(
      "서버 관리자만 텍스트·공지 채널에서 사용할 수 있습니다.",
    );
    return;
  }
  if (!permitted(channel)) {
    await privateReply(
      "봇에 채널 보기, 메시지 기록 보기, 메시지 관리 권한이 필요합니다.",
    );
    return;
  }
  if (active.has(channel.id)) {
    await privateReply(
      "이 채널에 이미 확인 대기 중이거나 실행 중인 삭제 작업이 있습니다.",
    );
    return;
  }
  active.add(channel.id);
  const key = channel.id + ":" + i.user.id;
  try {
    const cutoff = i.createdTimestamp - minutes * 60000;
    const yes = "clean:" + i.id,
      no = "cancel:" + i.id;
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setLabel("삭제")
        .setStyle(ButtonStyle.Danger)
        .setCustomId(yes),
      new ButtonBuilder()
        .setLabel("취소")
        .setStyle(ButtonStyle.Secondary)
        .setCustomId(no),
    );
    const date = new Date(cutoff).toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
      hour12: false,
    });
    const last = reports.get(key);
    const response = await i.reply({
      flags: MessageFlags.Ephemeral,
      withResponse: true,
      components: [row],
      content:
        (last ? "이전 작업 · " + last + "\n" : "") +
        "**채팅 삭제 확인**\n<#" +
        channel.id +
        ">에서 최근 " +
        label +
        "만 남기고 " +
        date +
        " (한국 시각) 이전 메시지를 한 번 삭제합니다.\n고정 메시지는 유지합니다. 봇 메시지와 첨부파일도 삭제되며 복구할 수 없습니다.\n60초 안에 확인해 주세요.",
    });
    const click = await response
      .resource!.message!.awaitMessageComponent({
        time: 60000,
        filter: (b) =>
          b.user.id === i.user.id &&
          b.channelId === channel.id &&
          b.guildId === i.guildId &&
          (b.customId === yes || b.customId === no),
      })
      .catch(() => null);
    if (!click) {
      await i.editReply({
        content: "확인 시간이 지나 취소되었습니다.",
        components: [],
      });
      return;
    }
    if (
      click.customId !== yes ||
      !click.memberPermissions?.has(P.Administrator) ||
      !permitted(channel)
    ) {
      await click.update({ content: "삭제를 취소했습니다.", components: [] });
      return;
    }
    await click.update({
      content:
        "삭제 중입니다. 오래 걸리면 완료 후 같은 명령어의 확인 화면에서 결과를 확인할 수 있습니다.",
      components: [],
    });
    const stats = { deleted: 0, pinned: 0, skipped: 0 };
    let result = "삭제 완료";
    try {
      await clean(channel, cutoff, stats);
    } catch {
      result = "권한 또는 Discord 요청 오류로 중단됨";
    }
    result +=
      " · 삭제 " +
      stats.deleted +
      "개 · 고정 유지 " +
      stats.pinned +
      "개 · 기타 제외 " +
      stats.skipped +
      "개";
    reports.set(key, result);
    await click
      .editReply({ content: result, components: [] })
      .catch(() => undefined);
  } finally {
    active.delete(channel.id);
  }
}
