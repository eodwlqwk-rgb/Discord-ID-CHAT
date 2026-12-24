export type Tag = "유튜브" | "치지직";
export interface Source {
  tag: Tag;
  id: string;
  name: string;
  icon?: string;
  uploads?: string;
}
export interface Notice {
  id: string;
  title: string;
  time: number;
  image?: string;
  url: string;
}
export interface Subscription {
  uid: string;
  guild: string;
  channel: string;
  source: Source;
  since: number;
  scanFrom?: number;
  seen: string[];
  pending: Notice[];
}
export class InputError extends Error {}

async function request(url: string) {
  const label = url.startsWith(service) ? "치지직" : "유튜브";
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
    if (!response.ok)
      throw new InputError(
        label + " API 요청 실패 (HTTP " + response.status + ")",
      );
    return (await response.json()) as any;
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError(
      label + " API 연결 또는 응답 오류입니다. 서버 네트워크를 확인해 주세요.",
    );
  }
}

function youtube(resource: string, params: Record<string, string>) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new InputError("YOUTUBE_API_KEY가 설정되지 않았습니다.");
  return request(
    "https://www.googleapis.com/youtube/v3/" +
      resource +
      "?" +
      new URLSearchParams({ ...params, key }),
  );
}

const service = "https://api.chzzk.naver.com/service/";
async function profile(id: string) {
  const { content: c } = await request(service + "v1/channels/" + id);
  if (c?.channelId !== id || !c.channelName)
    throw new InputError("치지직 채널 정보를 확인할 수 없습니다.");
  return c;
}
async function detail(id: string) {
  const data = await request(service + "v3/channels/" + id + "/live-detail");
  const c = data.content;
  if (data.code !== 200) throw new InputError("치지직 방송 상태 조회 실패");
  const reported = c?.channel?.channelId ?? c?.channelId;
  if (reported && reported !== id)
    throw new InputError("치지직 방송 채널 ID 불일치");
  return c;
}

export async function resolveSource(tag: Tag, raw: string): Promise<Source> {
  const invalid = new InputError("올바르지 않은 채널 링크입니다.");
  let url: URL, path: string;
  try {
    url = new URL(raw.trim());
    path = decodeURIComponent(url.pathname).replace(/\/$/, "");
  } catch {
    throw invalid;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port)
    throw invalid;
  const yt = /^(www\.|m\.)?youtube\.com$/.test(url.hostname);
  if (!yt && url.hostname !== "chzzk.naver.com") throw invalid;
  if (yt !== (tag === "유튜브"))
    throw new InputError("선택한 태그와 링크의 플랫폼이 일치하지 않습니다.");
  if (!yt) {
    const id = path
      .match(
        /^\/(?:live\/)?([a-f0-9]{32})(?:\/(?:live|videos|clips|community|about))?$/i,
      )?.[1]
      ?.toLowerCase();
    if (!id) throw invalid;
    const c = await profile(id).catch(async (error) => {
      const fallback = await detail(id);
      if (!fallback?.channel) throw error;
      return fallback.channel;
    });
    if (c?.channelId !== id || !c.channelName) throw invalid;
    return {
      tag,
      id,
      name: c.channelName,
      icon: c.channelImageUrl || undefined,
    };
  }
  const match = path.match(
    /^\/(?:(@[^/\s]+)|channel\/(UC[\w-]{22})|user\/([^/\s]+))(?:\/(?:videos|shorts|streams|featured))?$/,
  );
  if (!match) throw invalid;
  const result = await youtube("channels", {
    part: "snippet,contentDetails",
    [match[1] ? "forHandle" : match[2] ? "id" : "forUsername"]:
      match[1] || match[2] || match[3],
  });
  const c = result.items?.[0];
  if (!c?.id || !c.contentDetails?.relatedPlaylists?.uploads) throw invalid;
  return {
    tag,
    id: c.id,
    name: c.snippet.title,
    icon: c.snippet.thumbnails?.default?.url,
    uploads: c.contentDetails.relatedPlaylists.uploads,
  };
}

export async function latest(
  source: Source,
  since = Infinity,
): Promise<Notice[]> {
  if (source.tag === "치지직") {
    const channel = await profile(source.id).catch(() => undefined);
    if (channel?.openLive === false) return [];
    const c = await detail(source.id);
    if (!c && channel?.openLive)
      throw new InputError("치지직 방송 상세 정보가 아직 없습니다.");
    if (!c || c.status === "CLOSE" || c.status === "CLOSED") return [];
    if (c.status !== "OPEN" || !c.liveId)
      throw new InputError("치지직 방송 상태를 확인할 수 없습니다.");
    const time = Date.parse(
      String(c.openDate)
        .replace(" ", "T")
        .replace(/(T\d\d:\d\d:\d\d)$/, "$1+09:00"),
    );
    if (!Number.isFinite(time))
      throw new InputError("치지직 방송 시작 시각을 확인할 수 없습니다.");
    return [
      {
        id: String(c.liveId),
        title: c.liveTitle || source.name,
        time,
        image:
          c.liveImageUrl?.replace("{type}", "720") ||
          c.defaultThumbnailImageUrl,
        url: "https://chzzk.naver.com/live/" + source.id,
      },
    ];
  }
  const notices: Notice[] = [];
  let pageToken = "";
  do {
    const list = await youtube("playlistItems", {
      part: "contentDetails",
      playlistId: source.uploads!,
      maxResults: "50",
      ...(pageToken ? { pageToken } : {}),
    });
    const ids = list.items
      .map((v: any) => v.contentDetails.videoId)
      .filter(Boolean);
    if (!ids.length) break;
    const videos = await youtube("videos", {
      part: "snippet,status,liveStreamingDetails",
      id: ids.join(","),
    });
    for (const v of videos.items) {
      const s = v.snippet;
      if (
        v.status.privacyStatus !== "public" ||
        s.channelId !== source.id ||
        s.liveBroadcastContent !== "none" ||
        (v.liveStreamingDetails && !v.liveStreamingDetails.actualEndTime)
      )
        continue;
      const time = Date.parse(
        v.liveStreamingDetails?.actualEndTime || s.publishedAt,
      );
      if (Number.isFinite(time))
        notices.push({
          id: v.id,
          time,
          title: s.title || source.name,
          image: s.thumbnails?.maxres?.url || s.thumbnails?.high?.url,
          url: "https://www.youtube.com/watch?v=" + v.id,
        });
    }
    // Uploads are newest first. Follow additional pages after a burst or downtime.
    pageToken = list.nextPageToken || "";
    if (
      since === Infinity ||
      list.items.some(
        (item: any) => Date.parse(item.contentDetails.videoPublishedAt) < since,
      )
    )
      break;
  } while (pageToken);
  return notices.sort((a, b) => a.time - b.time);
}
