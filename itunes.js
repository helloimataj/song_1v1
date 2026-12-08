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

// `retries`: how many times to wait and retry when iTunes says we're over its rate limit.
async function interactiveFetchJson(url, { retries = 0 } = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  let data;
  for (let attempt = 0; ; attempt++) {
    try {
      data = await fetchJson(url);
      break;
    } catch (err) {
      if (!(err instanceof RateLimitedError)) throw err;
      if (attempt >= retries) throw new Error('iTunes is busy right now. Try again in a minute.');
      await sleep(5000 * (attempt + 1));
    }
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
  let appleMusicUrl = r.collectionViewUrl || null;
  if (appleMusicUrl) {
    // Song results link to the song inside the album; keep just the album link.
    const url = new URL(appleMusicUrl);
    url.searchParams.delete('i');
    appleMusicUrl = url.toString();
  }
  return {
    collectionId: r.collectionId,
    name: r.collectionName,
    artist: r.collectionArtistName || r.artistName,
    artistId: r.artistId || null,
    artworkUrl: r.artworkUrl100 || r.artworkUrl60 || null,
    year: r.releaseDate ? Number(r.releaseDate.slice(0, 4)) : null,
    trackCount: r.trackCount || null,
    clean: r.collectionExplicitness === 'cleaned',
    appleMusicUrl,
  };
}

const searchUrl = (term, entity, limit) =>
  'https://itunes.apple.com/search?' +
  new URLSearchParams({ term, entity, limit: String(limit), country: COUNTRY });

const EDITION = /\b(deluxe|extended|expanded|edition|remaster(ed)?|anniversary|bonus)\b/i;

// How well an album matches what was typed. Higher is better.
function relevance(c, query, artistQuery) {
  const album = c.info;
  const q = normalize(query);
  const name = normalize(album.name);
  const artist = normalize(album.artist);
  const words = q.split(' ').filter(Boolean);
  const haystack = ` ${name} ${artist} `;

  let score = 0;
  if (name === q) score += 100;
  else if (name.startsWith(q)) score += 60;
  else if (name.includes(q)) score += 40;
  else if (q.includes(name) && name.length > 3) score += 30; // "thriller michael jackson"
  // Share of typed words found in the album name or artist.
  score += 30 * (words.filter((w) => haystack.includes(` ${w} `)).length / (words.length || 1));

  // Popularity: iTunes ranks well-known albums first, and popular albums have
  // many of their songs show up in the song search.
  if (c.albumRank != null) score += 15 * (1 - c.albumRank / 25);
  score += Math.min(c.songHits.size * 6, 24);

  // Searching an artist's name: their own full albums first.
  if (artistQuery && artist === artistQuery) score += 25;
  if (/ - single$/i.test(album.name)) score -= 15;
  else if (/ - ep$/i.test(album.name)) score -= 5;
  else if (album.trackCount >= 7) score += 5;
  // Prefer the original over deluxe/remastered editions unless those were asked for.
  if (EDITION.test(album.name) && !EDITION.test(query)) score -= 5;
  return score;
}

async function artistAlbums(artistId) {
  const url =
    'https://itunes.apple.com/lookup?' +
    new URLSearchParams({ id: String(artistId), entity: 'album', limit: '50', country: COUNTRY });
  const results = (await interactiveFetchJson(url)).results || [];
  return {
    artistName: results.find((r) => r.wrapperType === 'artist')?.artistName || null,
    albums: results.filter((r) => r.wrapperType === 'collection'),
  };
}

const albumKey = (a) => `${normalize(a.name)}|${normalize(a.artist)}`;

// Album search that also finds albums iTunes' own album search misses.
// Combines several sources, then de-duplicates and ranks them:
//  1. iTunes album search
//  2. song search, keeping the albums those songs are on (some albums only
//     show up through their tracks)
//  3. if the query names an artist, that artist's own albums
//  4. if a top result is only the "clean" version, the artist's albums again,
//     to find the explicit original (iTunes search often returns only the clean one)
async function searchAlbums(term) {
  const [albumRes, songRes] = await Promise.allSettled([
    interactiveFetchJson(searchUrl(term, 'album', 25)),
    interactiveFetchJson(searchUrl(term, 'song', 50)),
  ]);
  if (albumRes.status === 'rejected' && songRes.status === 'rejected') throw albumRes.reason;
  const albumRows = (albumRes.value?.results || []).filter((r) => r.wrapperType === 'collection');
  const songRows = (songRes.value?.results || []).filter((r) => r.wrapperType === 'track' && r.kind === 'song');

  // collectionId -> { info, albumRank, songHits (distinct song titles found), order }
  const candidates = new Map();
  let order = 0;
  const add = (row) => {
    if (!row.collectionId || !row.collectionName) return null;
    let c = candidates.get(row.collectionId);
    if (!c) {
      c = { info: toAlbumInfo(row), albumRank: null, songHits: new Set(), order: order++ };
      candidates.set(row.collectionId, c);
    }
    return c;
  };
  albumRows.forEach((r, i) => (add(r).albumRank ??= i));
  // Alternate versions of one song ("The Ills (Live)") count once.
  songRows.forEach((r) => add(r)?.songHits.add(normalize(r.trackName)));

  const lookedUp = new Set();
  const addArtistAlbums = async (artistId) => {
    if (lookedUp.has(artistId)) return null;
    lookedUp.add(artistId);
    try {
      const { artistName, albums } = await artistAlbums(artistId);
      albums.forEach(add);
      return artistName;
    } catch {
      return null; // rate limited or failed: the other results are still useful
    }
  };

  // Does the query name an artist? ("denzel curry", or "denzel curry melt my eyez")
  const q = normalize(term);
  const artistCounts = new Map();
  for (const r of [...albumRows, ...songRows]) {
    const name = normalize(r.artistName || '');
    if (r.artistId && name.length > 2 && (name === q || ` ${q} `.includes(` ${name} `))) {
      artistCounts.set(r.artistId, (artistCounts.get(r.artistId) || 0) + 1);
    }
  }
  let artistQuery = null;
  if (artistCounts.size) {
    const [topArtist] = [...artistCounts].sort((a, b) => b[1] - a[1])[0];
    const name = await addArtistAlbums(topArtist);
    if (name) artistQuery = normalize(name);
  }

  const rank = () =>
    [...candidates.values()]
      .map((c) => ({ c, score: relevance(c, term, artistQuery) }))
      .sort((x, y) => y.score - x.score || x.c.order - y.c.order)
      .map(({ c }) => c);

  // A top result that is only the clean version: look for the explicit original.
  let ranked = rank();
  const explicitKeys = () => new Set(ranked.filter((c) => !c.info.clean).map((c) => albumKey(c.info)));
  const lonelyClean = ranked
    .slice(0, 5)
    .find((c) => c.info.clean && c.info.artistId && !explicitKeys().has(albumKey(c.info)));
  if (lonelyClean && (await addArtistAlbums(lonelyClean.info.artistId)) !== null) {
    // The explicit original inherits the clean version's popularity signals.
    for (const c of candidates.values()) {
      const twin = !c.info.clean && albumKey(c.info) === albumKey(lonelyClean.info) && c !== lonelyClean;
      if (twin) {
        c.albumRank ??= lonelyClean.albumRank;
        if (lonelyClean.songHits.size > c.songHits.size) c.songHits = lonelyClean.songHits;
        c.order = Math.min(c.order, lonelyClean.order);
      }
    }
    ranked = rank();
  }

  // Hide clean versions when the explicit version of the same album is listed.
  const explicit = explicitKeys();
  return ranked
    .filter((c) => !c.info.clean || !explicit.has(albumKey(c.info)))
    .slice(0, 30)
    .map(({ info: { clean, artistId, ...a } }) => (clean ? { ...a, name: `${a.name} (Clean)` } : a));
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
  const data = await interactiveFetchJson(url, { retries: 2 });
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
