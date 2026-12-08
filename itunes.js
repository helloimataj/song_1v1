// Minimal client for Apple's free iTunes Search API (no key needed).
// Docs: https://performance-partners.apple.com/search-api
//
// Apple allows roughly 20 requests per minute, so every request goes through
// a single queue that waits MIN_INTERVAL_MS between calls.

const COUNTRY = process.env.ITUNES_COUNTRY || 'US';
const MIN_INTERVAL_MS = 3200;

let queue = Promise.resolve();
let lastRequestAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function throttledFetchJson(url) {
  const run = async () => {
    for (let attempt = 1; ; attempt++) {
      const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();

      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      // Apple answers 403 or 429 when you go over the rate limit: back off and retry.
      if ((res.status === 403 || res.status === 429) && attempt < 4) {
        await sleep(attempt * 30000);
        continue;
      }
      if (!res.ok) throw new Error(`iTunes responded ${res.status}`);
      return res.json();
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

// ---------- Matching ----------

function normalize(s) {
  return String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip accents (Beyoncé -> beyonce)
    .replace(/\s*[([].*?[)\]]/g, '') // drop "(Remastered 2011)" etc.
    .replace(/\s+(feat\.?|ft\.?|featuring)\s.*$/, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// "Mark Ronson ft. Bruno Mars" -> ["Mark Ronson", "Bruno Mars"]
function artistParts(artist) {
  return String(artist)
    .split(/\s*(?:,|&|\bx\b|\band\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
}

const UNWANTED = /\b(live|remix|karaoke|instrumental|cover|tribute|acoustic|unplugged|sped up|slowed|demo|edit|mix|version|made famous)\b/i;

function score(result, title, artist) {
  const wantTitle = normalize(title);
  const gotTitle = normalize(result.trackName);
  const gotArtist = normalize(result.artistName);
  let s = 0;

  if (gotTitle === wantTitle) s += 4;
  else if (gotTitle.startsWith(wantTitle) || wantTitle.startsWith(gotTitle)) s += 2;

  const parts = artistParts(artist).map(normalize);
  if (parts.length && gotArtist === parts[0]) s += 4;
  else if (parts.some((p) => gotArtist.includes(p) || p.includes(gotArtist))) s += 3;

  // Prefer the original recording over live versions, remixes, karaoke tracks…
  const fullName = `${result.trackName} ${result.collectionName || ''} ${result.artistName}`;
  if (UNWANTED.test(fullName) && !UNWANTED.test(title)) s -= 2;

  return s;
}

function toSongInfo(r) {
  return {
    itunesTrackId: r.trackId,
    album: r.collectionName || null,
    artworkUrl: r.artworkUrl100 || r.artworkUrl60 || null,
    previewUrl: r.previewUrl || null,
    appleMusicUrl: r.trackViewUrl || null,
  };
}

// Find the best iTunes match for a song. Returns null if nothing fits well enough.
async function findSong(title, artist) {
  const term = `${title} ${artistParts(artist)[0] || artist}`;
  const url =
    'https://itunes.apple.com/search?' +
    new URLSearchParams({ term, entity: 'song', limit: '15', country: COUNTRY });
  const data = await throttledFetchJson(url);

  let best = null;
  let bestScore = -Infinity;
  for (const r of data.results || []) {
    if (r.kind !== 'song') continue;
    const s = score(r, title, artist);
    if (s > bestScore) [best, bestScore] = [r, s]; // ties keep Apple's own ordering
  }
  // Require the title AND artist to match reasonably well.
  return best && bestScore >= 5 ? toSongInfo(best) : null;
}

// Fetch one exact track by its iTunes ID (used for manual overrides in songs.json).
async function lookupTrack(trackId) {
  const url =
    'https://itunes.apple.com/lookup?' +
    new URLSearchParams({ id: String(trackId), entity: 'song', country: COUNTRY });
  const data = await throttledFetchJson(url);
  const r = (data.results || []).find((x) => x.kind === 'song');
  return r ? toSongInfo(r) : null;
}

// iTunes artwork URLs end in e.g. "/100x100bb.jpg"; any size up to the original works.
function artworkAt(url, size) {
  return url ? url.replace(/\/\d+x\d+bb\.(jpg|png)$/, `/${size}x${size}bb.$1`) : null;
}

module.exports = { findSong, lookupTrack, artworkAt, normalize };
