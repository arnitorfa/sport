// Fetches sports schedule from RÚV's public GraphQL API
// Endpoint: https://spilari.nyr.ruv.is/gql/
// No authentication required.
// Only returns events marked as live broadcasts (is_live === true).

const GQL_ENDPOINT = 'https://spilari.nyr.ruv.is/gql/';

const SCHEDULE_QUERY = `
  query getSchedule($channel: Channels!, $date: String!) {
    Schedule(channel: $channel, date: $date) {
      events {
        id
        title
        subtitle
        start_time
        end_time
        is_live
        is_rerun
        description
        image
        scope
        slug
        programId
        episodeId
      }
    }
  }
`;

// Keywords that identify sports programmes in RÚV's schedule.
const SPORT_KEYWORDS = {
  fb:        ['fótbolti', 'fótbolta', 'fótboltinn', 'fótboltans', 'fótboltaleik',
              'knattspyrna', 'knattspyrnu', 'premier league', 'champions league',
              'besta deild', 'urvalsdeild', 'mls', 'bundesliga', 'la liga',
              'serie a', 'ligue 1', 'allsvenskan', 'eliteserien', 'landsleikur',
              'meistaradeild', 'europa league', 'world cup', 'em í fótbolta',
              'hm í fótbolta', 'hm kvenna', 'em kvenna', 'undankeppni hm',
              'undankeppni em', 'sambandsdeildin', 'lengjudeild', 'nations league'],
  hb:        ['handbolti', 'handbolta', 'handboltinn', 'handbolt', 'hanbolt',
              'handknattleik', 'handball', 'em í handbolt', 'hm í handbolt'],
  kb:        ['körfubolti', 'basketball', 'nba', 'euroleague', 'em í körfubolta'],
  f1:        ['formúla 1', 'formula 1', 'grand prix', 'motogp', 'indycar',
              'mótorsport', 'motorsport', 'nascar', 'rally', 'rallycross',
              'superbike', 'wrc', 'dakar'],
  hesta:     ['royal ascot', 'horse racing', 'hestakeppni', 'hestamennska',
              'equestrian', 'thoroughbred'],
  tennis:    ['tennis', 'wimbledon', 'roland garros', 'atp', 'wta'],
  golf:      ['golf', 'pga tour', 'masters golf', 'ryder cup'],
  mma:       [' mma ', 'boksíþróttir', ' ufc ', 'boxing'],
  hockey:    ['íshokkí', 'ice hockey', ' nhl ', 'khl'],
  ski:       ['skíðakeppni', 'slalom', 'alpine skiing', 'biathlon', 'langrenn',
              'ski jumping', 'skíðahlaupamaður'],
  snooker:   ['snóker', 'snooker'],
  baseball:  ['hafnabolti', 'baseball', 'mlb'],
  darts:     ['pílukast', 'darts', ' pdc '],
  pool:      ['biljard', 'billiards', 'pool keppni'],
  gym:       ['fimleikar', 'gymnastics', 'þyngdarlyftingar', 'weightlifting'],
  cycling:   ['hjólreiðar', 'cycling', 'tour de france', 'giro d\'italia', 'vuelta'],
  athletics: ['frjálsar íþróttir', 'athletics', 'maraþon', 'marathon', 'hlaupakeppni'],
  rugby:     ['rugby', 'american football', 'nfl', 'six nations'],
};

const TITLE_SPORT_KEYWORDS = {
  fb:        ['fótbolti', 'knattspyrna', 'leikurinn', 'premier league', 'besta deild', 'urvalsdeild', 'meistaradeild'],
  hb:        ['handbolti'],
  kb:        ['körfubolti', 'nba'],
  f1:        ['formúla 1', 'formula 1', 'grand prix', 'mótorsport', 'motorsport'],
  tennis:    ['tennis', 'wimbledon', 'roland garros'],
  golf:      ['golf'],
  mma:       ['mma', 'boxing', 'ufc'],
  hockey:    ['íshokkí', 'nhl'],
  ski:       ['skíðakeppni', 'slalom'],
  snooker:   ['snóker', 'snooker'],
  baseball:  ['hafnabolti', 'baseball'],
  darts:     ['pílukast', 'darts'],
  pool:      ['biljard'],
  gym:       ['fimleikar', 'gymnastics'],
  cycling:   ['hjólreiðar', 'tour de france'],
  athletics: ['frjálsar íþróttir', 'athletics'],
  rugby:     ['rugby', 'nfl'],
};

const EXACT_SPORT_TITLES = new Set([
  'íþróttir', 'íþróttadagurinn', 'leikurinn í dag', 'beint á netinu',
  'leiðin á hm', 'leiðin á em', 'knattspyrnuþátturinn',
]);

const NON_SPORT_BLACKLIST = [
  'fréttir', 'kastljós', 'veður', 'vikinglottó', 'krakkaruv', 'krakkafréttir',
  'dagskrárlok', 'blaðamannafundur', 'spurningastofan', 'útsvar', 'þáttur',
  'heimaleikfimi', 'svanasöngur', 'heimilisl', 'okkar á milli', 'ray rannsakar',
];

// RÚV encodes the sport in the image filename (base64url-encoded config inside
// the image URL path), e.g. EM_KVENNA_HANBOLTA26 → handball, …FOTBOLTA… →
// football. This is RÚV's own categorization, so it's the most reliable signal
// — it resolves cases where the title is just "Team A - Team B" or "Stofan"
// with empty subtitle, and disambiguates women's EM/HM (handball vs football).
function sportFromFilename(s) {
  // NB: RÚV often writes "HANBOLTA" (no d) — match both stems.
  if (/hanbolt|handbolt|handball|handknatt/.test(s)) return 'hb';
  if (/fotbolt|fótbolt|knattspyrn|football|soccer/.test(s)) return 'fb';
  if (/korfubolt|körfubolt|korfuknatt|basket/.test(s)) return 'kb';
  if (/ishokk|íshokk|hockey/.test(s)) return 'hockey';
  if (/golf/.test(s)) return 'golf';
  if (/tennis/.test(s)) return 'tennis';
  if (/motorsport|mótorsport|formula|formúla|motogp/.test(s)) return 'f1';
  if (/\bsund\b|swimming/.test(s)) return 'swimming';
  if (/fimleik|gymnast/.test(s)) return 'gym';
  if (/frjals|frjáls|athletics|maraþon|maraton/.test(s)) return 'athletics';
  if (/skíð|skidi|alpine|slalom|biathlon|langrenn/.test(s)) return 'ski';
  if (/hjolrei|hjólrei|cycling/.test(s)) return 'cycling';
  if (/pilukast|pílukast|darts/.test(s)) return 'darts';
  if (/sn[oó]ker|snooker/.test(s)) return 'snooker';
  return null;
}

function detectSportFromImage(imageUrl) {
  if (!imageUrl) return null;
  try {
    const seg = imageUrl.replace(/^https?:\/\/[^/]+\//, '').split(/[?#]/)[0];
    const b64 = seg.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(b64, 'base64').toString('utf8').toLowerCase();
    return sportFromFilename(decoded);
  } catch (e) { return null; }
}

function detectSport(title, subtitle, description, image) {
  const titleLow = title.toLowerCase();
  const text = `${titleLow} ${(subtitle || '').toLowerCase()} ${(description || '').toLowerCase()}`;

  if (NON_SPORT_BLACKLIST.some(bl => titleLow.includes(bl))) return null;

  // 1) Image filename — RÚV's own sport tag, the most reliable signal.
  const fromImg = detectSportFromImage(image);
  if (fromImg) return fromImg;

  // 2) Fall back to title/text keywords.
  if (EXACT_SPORT_TITLES.has(titleLow.trim())) return 'fb';
  for (const [sport, keywords] of Object.entries(TITLE_SPORT_KEYWORDS)) {
    if (keywords.some(kw => titleLow.includes(kw))) return sport;
  }
  for (const [sport, keywords] of Object.entries(SPORT_KEYWORDS)) {
    if (keywords.some(kw => text.includes(kw))) return sport;
  }
  return null;
}

function buildSubjects(title, subtitle, description, sport) {
  const subjects = [];
  if (subtitle) {
    const parts = subtitle.split('·').map(s => s.trim());
    if (parts.length > 1) {
      const comp = parts[parts.length - 1];
      const slug = comp.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      subjects.push({ key: `c:${slug}`, label: comp, type: 'comp' });
    }
  }
  const vsMatch = title.match(/^(.+?)\s*[–—-]\s*(.+)$/);
  if (vsMatch) {
    for (const teamName of [vsMatch[1].trim(), vsMatch[2].trim()]) {
      const slug = teamName.toLowerCase().replace(/[^a-záðéíóúýþæö0-9]+/g, '-').replace(/^-|-$/g, '');
      subjects.push({ key: `t:${slug}-${sport || 'fb'}`, label: teamName, type: 'team' });
    }
  }
  return subjects;
}

function normalizeEvent(ev, channel) {
  // ── Live-only filter ──────────────────────────────────────────────────────
  // Skip reruns and pre-recorded shows; only keep live broadcasts.
  if (!ev.is_live) return null;

  const title = ev.title || '';
  const subtitle = ev.subtitle || '';
  const description = ev.description || '';
  const sport = detectSport(title, subtitle, description, ev.image);
  if (!sport) return null;

  const start = new Date(ev.start_time);
  const end = new Date(ev.end_time);
  const now = new Date();

  let status = 'upcoming';
  if (start <= now && now < end) status = 'live';
  else if (end < now) status = 'done';

  const timeStr = start.toLocaleTimeString('is-IS', { hour: '2-digit', minute: '2-digit', timeZone: 'Atlantic/Reykjavik' });
  const endTimeStr = end.toLocaleTimeString('is-IS', { hour: '2-digit', minute: '2-digit', timeZone: 'Atlantic/Reykjavik' });

  // Human-readable channel name for display
  const channelDisplayNames = { ruv: 'RÚV', ruv2: 'RÚV 2' };
  const channelName = channelDisplayNames[channel] || channel.toUpperCase();

  return {
    id: `ruv-${ev.id}`,
    time: timeStr,
    endTime: endTimeStr,
    startIso: ev.start_time,
    endIso: ev.end_time,
    sport,
    station: 'ruv',
    channelName,
    title: ev.title,
    sub: ev.subtitle || '',
    comp: ev.subtitle ? ev.subtitle.split('·').pop().trim() : '',
    status,
    subjects: buildSubjects(title, subtitle, description, sport),
    image: ev.image || null,
    sourceUrl: `https://www.ruv.is/sjonvarp/beint/${channel}`,
  };
}

async function fetchRuvChannel(channel, queryDateStr, keepDateStr, fetch) {
  // Fetch RÚV schedule for a given query date and return events that
  // actually start on keepDateStr (Reykjavík time).
  const events = [];
  try {
    const resp = await fetch(GQL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'https://www.ruv.is',
      },
      body: JSON.stringify({
        query: SCHEDULE_QUERY,
        variables: { channel, date: queryDateStr },
      }),
    });
    if (!resp.ok) {
      console.warn(`RÚV fetch failed for ${channel} (${queryDateStr}): HTTP ${resp.status}`);
      return events;
    }
    const data = await resp.json();
    const raw = data?.data?.Schedule?.events || [];
    console.log(`RÚV ${channel} (${queryDateStr}): ${raw.length} events total`);
    for (const ev of raw) {
      const normalized = normalizeEvent(ev, channel);
      if (!normalized) continue;
      const evStartDate = new Date(ev.start_time)
        .toLocaleDateString('sv-SE', { timeZone: 'Atlantic/Reykjavik' });
      if (evStartDate !== keepDateStr) continue;
      events.push(normalized);
    }
  } catch (err) {
    console.error(`RÚV fetch error for ${channel} (${queryDateStr}):`, err.message);
  }
  return events;
}

export async function fetchRuvSchedule(date, fetch) {
  const dateStr = date.toISOString().slice(0, 10);

  // RÚV uses a "broadcast day" that runs roughly 06:00–05:59 the next calendar day.
  // A match starting at 00:45 on the 16th appears in the *15th's* schedule response.
  // Fix: also query the previous day and keep any events that start on dateStr.
  const prevDate = new Date(date);
  prevDate.setUTCDate(prevDate.getUTCDate() - 1);
  const prevDateStr = prevDate.toISOString().slice(0, 10);

  const channels = ['ruv', 'ruv2'];
  const allEvents = [];
  const seen = new Set();

  for (const channel of channels) {
    // Query current day and previous day in parallel
    const [curr, prev] = await Promise.all([
      fetchRuvChannel(channel, dateStr,     dateStr, fetch),
      fetchRuvChannel(channel, prevDateStr, dateStr, fetch),
    ]);
    for (const ev of [...curr, ...prev]) {
      if (!seen.has(ev.id)) {
        seen.add(ev.id);
        allEvents.push(ev);
      }
    }
  }

  console.log(`RÚV live sports events: ${allEvents.length}`);
  return allEvents;
}
