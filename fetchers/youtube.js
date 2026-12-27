// YouTube live/upcoming streams for a channel — via the YouTube Data API v3.
// Gives EXACT scheduled start times, live status and titles for each stream,
// which a channel can't otherwise expose (RSS only lists published videos).
//
// Requires a free API key (Google Cloud Console → YouTube Data API v3):
//   Vercel → Settings → Environment Variables → YOUTUBE_API_KEY = <key>
// Without a key this module returns null so callers can fall back gracefully.
//
// Quota: search.list costs 100 units each; we do live + upcoming = ~200 units
// per (cold) fetch, then one cheap videos.list (1 unit). The default free quota
// is 10,000 units/day — plenty given the in-memory cache below.

const API = 'https://www.googleapis.com/youtube/v3';

// Small in-memory cache (channelId+date → events). Warm lambdas reuse it so we
// don't spend quota on every request. 4-minute TTL keeps live status fresh.
const CACHE_TTL_MS = 4 * 60 * 1000;
const _cache = new Map();
const _inflight = new Map();

async function apiGet(path, fetch) {
  const resp = await fetch(`${API}/${path}`, {
    headers: { 'Accept': 'application/json' },
  });
  if (!resp.ok) throw new Error(`YouTube API HTTP ${resp.status}`);
  return resp.json();
}

// Search returns video IDs for a given eventType ('live' | 'upcoming').
// NB: search.list eventType=upcoming is unreliable (often returns 0 even when
// the channel clearly has scheduled streams) — we use it only as a supplement.
async function searchVideoIds(channelId, eventType, apiKey, fetch) {
  const params = new URLSearchParams({
    part: 'id', channelId, type: 'video', eventType,
    maxResults: '25', key: apiKey,
  });
  const data = await apiGet(`search?${params}`, fetch);
  return (data.items || []).map((it) => it.id && it.id.videoId).filter(Boolean);
}

// Reliable + cheap: the channel's "uploads" playlist (UC… → UU…) lists recent
// videos AND scheduled upcoming live streams. 1 quota unit per page. We page
// through a couple of pages so upcoming streams aren't pushed out by highlight
// uploads on busy channels.
async function uploadsVideoIds(channelId, apiKey, fetch, pages = 2) {
  const uploads = 'UU' + channelId.slice(2);
  const ids = [];
  let pageToken = '';
  for (let i = 0; i < pages; i++) {
    const params = new URLSearchParams({
      part: 'contentDetails', playlistId: uploads, maxResults: '50', key: apiKey,
    });
    if (pageToken) params.set('pageToken', pageToken);
    let data;
    try { data = await apiGet(`playlistItems?${params}`, fetch); }
    catch (e) { break; }
    for (const it of data.items || []) {
      const vid = it.contentDetails && it.contentDetails.videoId;
      if (vid) ids.push(vid);
    }
    pageToken = data.nextPageToken || '';
    if (!pageToken) break;
  }
  return ids;
}

function statusFromDetails(d) {
  if (!d) return 'upcoming';
  if (d.actualEndTime) return 'done';
  if (d.actualStartTime) return 'live';
  return 'upcoming';
}

// Fetch ALL of a channel's live/scheduled/recent streams once, cached per
// channel (not per date) — the uploads playlist is the same regardless of which
// date we display, so warming 10 dates costs ONE upstream fetch, not ten.
// Returns an array of raw stream records, or null on total failure (no key).
async function getChannelStreams(channelId, apiKey, fetch) {
  const hit = _cache.get(channelId);
  if (hit && Date.now() - hit.t < CACHE_TTL_MS) return hit.v;
  if (_inflight.has(channelId)) return _inflight.get(channelId);

  const work = (async () => {
    // Candidate IDs: uploads playlist (reliable for scheduled upcoming streams)
    // + search eventType=live (reliable for what's live right now).
    const [uploads, live] = await Promise.all([
      uploadsVideoIds(channelId, apiKey, fetch).catch(() => []),
      searchVideoIds(channelId, 'live', apiKey, fetch).catch(() => []),
    ]);
    const ids = [...new Set([...uploads, ...live])];
    if (ids.length === 0) return [];

    // videos.list for streaming details — batched (max 50 ids per call)
    const raw = [];
    for (let i = 0; i < ids.length; i += 50) {
      const params = new URLSearchParams({
        part: 'snippet,liveStreamingDetails',
        id: ids.slice(i, i + 50).join(','), key: apiKey,
      });
      try {
        const data = await apiGet(`videos?${params}`, fetch);
        for (const v of data.items || []) {
          const d = v.liveStreamingDetails || {};
          const startStr = d.scheduledStartTime || d.actualStartTime;
          if (!startStr) continue; // not a live stream → skip highlights/vlogs
          const sn = v.snippet || {};
          const thumb = sn.thumbnails && (sn.thumbnails.medium || sn.thumbnails.high || sn.thumbnails.default);
          raw.push({
            videoId: v.id,
            title: sn.title || '',
            thumbUrl: thumb ? thumb.url : null,
            scheduledStartTime: d.scheduledStartTime || null,
            actualStartTime: d.actualStartTime || null,
            actualEndTime: d.actualEndTime || null,
          });
        }
      } catch (e) { /* skip this batch */ }
    }
    console.log(`YouTube ${channelId}: ${raw.length} live/scheduled streams`);
    return raw;
  })();

  _inflight.set(channelId, work);
  try {
    const v = await work;
    _cache.set(channelId, { t: Date.now(), v });
    return v;
  } catch (err) {
    console.warn(`YouTube fetch failed for ${channelId}:`, err.message);
    return null;
  } finally {
    _inflight.delete(channelId);
  }
}

// Returns events for streams that START on `dateStr` (UTC date, matching the
// app's UTC-based date buckets). channelMeta carries the sport/station labels.
export async function fetchYoutubeStreams(channelId, dateStr, fetch, apiKey, channelMeta) {
  if (!apiKey) return null; // no key configured → let caller fall back
  const streams = await getChannelStreams(channelId, apiKey, fetch);
  if (streams === null) return null;

  const events = [];
  for (const s of streams) {
    const startStr = s.scheduledStartTime || s.actualStartTime;
    const start = new Date(startStr);
    if (isNaN(start)) continue;
    if (start.toISOString().slice(0, 10) !== dateStr) continue; // only this UTC date

    const end = s.actualEndTime ? new Date(s.actualEndTime)
      : new Date(start.getTime() + 3 * 60 * 60 * 1000); // assume ~3h if unknown
    const status = statusFromDetails(s);

    events.push({
      id: `yt-${s.videoId}`,
      time: start.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: 'Atlantic/Reykjavik' }),
      endTime: end.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', timeZone: 'Atlantic/Reykjavik' }),
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      sport: channelMeta.sport,
      station: 'youtube',
      channelName: 'YouTube',
      title: s.title || channelMeta.title,
      sub: channelMeta.sub || '',
      comp: channelMeta.comp || '',
      status,
      subjects: channelMeta.subjects || [],
      image: s.thumbUrl,
      sourceUrl: `https://www.youtube.com/watch?v=${s.videoId}`,
    });
  }
  events.sort((a, b) => new Date(a.startIso) - new Date(b.startIso));
  return events;
}
