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
  const headers = url.startsWith(service) ? credentials() : undefined;
  try {
    const response = await fetch(url, {
      headers,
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

const service = "https://openapi.chzzk.naver.com/open/v1/";
function credentials() {
  const id = process.env.CHZZK_CLIENT_ID?.trim(),
    secret = process.env.CHZZK_CLIENT_SECRET?.trim();
  if (!id || !secret)
    throw new InputError(
      "서버 .env에 CHZZK_CLIENT_ID와 CHZZK_CLIENT_SECRET을 설정해 주세요.",
    );
  return {
    "Client-Id": id,
    "Client-Secret": secret,
    "Content-Type": "application/json",
  };
}
async function official(path: string) {
  const body = await request(service + path);
  if (!Array.isArray(body?.content?.data))
    throw new InputError("치지직 공식 API 응답 형식 오류");
  return body.content;
}
async function profile(id: string) {
  const result = await official(
    "channels?channelIds=" + encodeURIComponent(id),
  );
  const channel = result.data.find((c: any) => c.channelId === id);
  if (!channel?.channelName)
    throw new InputError("치지직에서 채널을 찾지 못했습니다.");
  return channel;
}

// Channel metadata has no live status. Walk the public feed once per cycle.
export async function* broadcasts(ids: Iterable<string>) {
  const wanted = new Set(ids),
    visited = new Set<string>();
  let next = "";
  while (wanted.size) {
    if (visited.has(next)) throw new InputError("치지직 방송 목록 페이지 중복");
    visited.add(next);
    const page = await official(
      "lives?" + new URLSearchParams({ size: "20", ...(next ? { next } : {}) }),
    );
    for (const c of page.data) {
      if (!wanted.has(c.channelId) || !c.liveId) continue;
      const time = Date.parse(
        String(c.openDate)
          .replace(" ", "T")
          .replace(/(T\d\d:\d\d:\d\d(?:\.\d+)?)$/, "$1+09:00"),
      );
      if (!Number.isFinite(time)) continue;
      wanted.delete(c.channelId);
      const item: Notice = {
        id: String(c.liveId),
        time,
        title: c.liveTitle || c.channelName || "LIVE",
        image: c.liveThumbnailImageUrl?.replace("{type}", "720"),
        url: "https://chzzk.naver.com/live/" + c.channelId,
      };
      yield { id: c.channelId, item };
    }
    next = page.page?.next || "";
    if (!next || !wanted.size) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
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
    const c = await profile(id);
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
    for await (const result of broadcasts([source.id])) return [result.item];
    return [];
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
