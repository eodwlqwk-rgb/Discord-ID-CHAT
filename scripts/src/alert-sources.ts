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
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return (await response.json()) as any;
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
    const id = path.match(/^\/(?:live\/)?([a-f0-9]{32})$/i)?.[1]?.toLowerCase();
    if (!id) throw invalid;
    const { content: c } = await request(service + "v1/channels/" + id);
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
    const data = await request(
      service + "v3/channels/" + source.id + "/live-detail",
    );
    const c = data.content;
    if (data.code !== 200) throw new Error("CHZZK unavailable");
    if (!c || c.status === "CLOSE" || c.status === "CLOSED") return [];
    if (c.status !== "OPEN" || !c.liveId)
      throw new Error("Unknown live status");
    const time = Date.parse(
      String(c.openDate)
        .replace(" ", "T")
        .replace(/(T\d\d:\d\d:\d\d)$/, "$1+09:00"),
    );
    if (!Number.isFinite(time)) throw new Error("Missing start time");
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
