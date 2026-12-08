// Minimal client for Apple's free iTunes Search API (no key needed).
// Docs: https://performance-partners.apple.com/search-api
//
// Apple allows roughly 20 requests per minute. Background work (filling in
// album art) goes through a queue that waits MIN_INTERVAL_MS between calls.
// Requests a person is waiting on (searches, starting a battle) skip the
// queue, and the background queue backs off to make room for them.

const COUNTRY = process.env.ITUNES_COUNTRY || 'US';
const MIN_INTERVAL_MS = 3200;

let queue = Promise.resolve();
let lastRequestAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class RateLimitedError extends Error {}

async function fetchJson(url) {
  lastRequestAt = Date.now();
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  // Apple answers 403 or 429 when you go over the rate limit.
  if (res.status === 403 || res.status === 429) throw new RateLimitedError('iTunes rate limit hit');
  if (!res.ok) throw new Error(`iTunes responded ${res.status}`);
  return res.json();
}

// Background requests: one at a time, spaced out, retried with back-off.
function throttledFetchJson(url) {
  const run = async () => {
    for (let attempt = 1; ; attempt++) {
      const wait = lastRequestAt + MIN_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      try {
        return await fetchJson(url);
      } catch (err) {
        if (!(err instanceof RateLimitedError) || attempt >= 4) throw err;
        await sleep(attempt * 30000);
      }
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

// Interactive requests: straight away, with a small in-memory cache.
const cache = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000;

async function interactiveFetchJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  let data;
  try {
    data = await fetchJson(url);
  } catch (err) {
    if (err instanceof RateLimitedError) {
      throw new Error('iTunes is busy right now. Try again in a minute.');
    }
    throw err;
  }
  if (cache.size > 500) cache.delete(cache.keys().next().value); // drop the oldest
  cache.set(url, { at: Date.now(), data });
  return data;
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

// ---------- Albums ----------

function toAlbumInfo(r) {
  return {
    collectionId: r.collectionId,
    name: r.collectionName,
    artist: r.artistName,
    artworkUrl: r.artworkUrl100 || r.artworkUrl60 || null,
    year: r.releaseDate ? Number(r.releaseDate.slice(0, 4)) : null,
    trackCount: r.trackCount || null,
    appleMusicUrl: r.collectionViewUrl || null,
  };
}

async function searchAlbums(term) {
  const url =
    'https://itunes.apple.com/search?' +
    new URLSearchParams({ term, entity: 'album', limit: '25', country: COUNTRY });
  const data = await interactiveFetchJson(url);
  return (data.results || [])
    .filter((r) => r.wrapperType === 'collection' && r.collectionId)
    .map(toAlbumInfo);
}

// "Come Together (2019 Mix)" -> "Come Together", "Help! - Remastered 2009" -> "Help!".
// Only strips reissue labels; "(Kygo Remix)" and "(Live)" stay, since those are different recordings.
const REISSUE = String.raw`remaster(?:ed)?|\d{4} mix|mono|stereo|bonus track|single version|album version`;
function cleanTitle(title) {
  return String(title)
    .replace(new RegExp(String.raw`\s*[([][^)\]]*\b(?:${REISSUE})\b[^)\]]*[)\]]`, 'gi'), '')
    .replace(new RegExp(String.raw`\s+-\s+[^-]*\b(?:${REISSUE})\b.*$`, 'i'), '')
    .trim();
}

// An album and its songs, in disc and track order.
async function getAlbumTracks(collectionId) {
  const url =
    'https://itunes.apple.com/lookup?' +
    new URLSearchParams({ id: String(collectionId), entity: 'song', country: COUNTRY });
  const data = await interactiveFetchJson(url);
  const results = data.results || [];
  const albumRow = results.find((r) => r.wrapperType === 'collection');
  if (!albumRow) return null;

  const tracks = results
    .filter((r) => r.wrapperType === 'track' && r.kind === 'song')
    .sort((a, b) => (a.discNumber - b.discNumber) || (a.trackNumber - b.trackNumber))
    .map((r) => ({
      ...toSongInfo(r),
      title: cleanTitle(r.trackName) || r.trackName,
      artist: r.artistName,
    }));
  return { album: toAlbumInfo(albumRow), tracks };
}

// iTunes artwork URLs end in e.g. "/100x100bb.jpg"; any size up to the original works.
function artworkAt(url, size) {
  return url ? url.replace(/\/\d+x\d+bb\.(jpg|png)$/, `/${size}x${size}bb.$1`) : null;
}

module.exports = { findSong, lookupTrack, searchAlbums, getAlbumTracks, cleanTitle, artworkAt, normalize };
