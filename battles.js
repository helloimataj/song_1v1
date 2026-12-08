// Album battles: pick two albums, and their songs face off one round at a time.
// Each round is an ordinary matchup, so votes go through /api/vote and count
// toward the global song rankings too.

const crypto = require('node:crypto');
const express = require('express');
const db = require('./db');
const itunes = require('./itunes');

const router = express.Router();

const stmt = {
  upsertAlbum: db.prepare(`
    INSERT INTO albums (collection_id, name, artist, artwork_url, release_year, apple_music_url)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (collection_id) DO UPDATE SET
      name = excluded.name, artist = excluded.artist, artwork_url = excluded.artwork_url,
      release_year = excluded.release_year, apple_music_url = excluded.apple_music_url
  `),
  albumById: db.prepare('SELECT * FROM albums WHERE collection_id = ?'),
  songByTrackId: db.prepare('SELECT id FROM songs WHERE itunes_track_id = ? LIMIT 1'),
  songByName: db.prepare('SELECT id FROM songs WHERE title = ? AND artist = ?'),
  insertSong: db.prepare(`
    INSERT INTO songs
      (title, artist, album, artwork_url, preview_url, apple_music_url, itunes_track_id,
       lookup_status, looked_up_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'found', datetime('now'))
  `),
  insertBattle: db.prepare('INSERT INTO battles (id, album_a, album_b) VALUES (?, ?, ?)'),
  insertRound: db.prepare(
    'INSERT INTO matchups (id, song_a, song_b, battle_id, round) VALUES (?, ?, ?, ?, ?)'
  ),
  battleById: db.prepare('SELECT * FROM battles WHERE id = ?'),
  rounds: db.prepare(`
    SELECT m.id AS matchup_id, m.round, v.winner_id,
           a.id AS a_id, a.title AS a_title, a.artist AS a_artist, a.preview_url AS a_preview,
           a.apple_music_url AS a_link,
           b.id AS b_id, b.title AS b_title, b.artist AS b_artist, b.preview_url AS b_preview,
           b.apple_music_url AS b_link
    FROM matchups m
    JOIN songs a ON a.id = m.song_a
    JOIN songs b ON b.id = m.song_b
    LEFT JOIN votes v ON v.matchup_id = m.id
    WHERE m.battle_id = ?
    ORDER BY m.round
  `),
};

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Find the song in our database, or add it. Reuses an existing song (and its rating)
// when it's the same iTunes track, or has the same title and artist.
function songIdFor(track, album) {
  const existing =
    stmt.songByTrackId.get(track.itunesTrackId) || stmt.songByName.get(track.title, track.artist);
  if (existing) return existing.id;
  const result = stmt.insertSong.run(
    track.title, track.artist, album.name, track.artworkUrl, track.previewUrl,
    track.appleMusicUrl, track.itunesTrackId
  );
  return Number(result.lastInsertRowid);
}

// Songs face off in track order: track 1 vs track 1, track 2 vs track 2, and so on.
// Each extra song on the longer album faces a random song from the shorter one
// (drawn without repeats until every song has been used once).
function buildRounds(idsA, idsB) {
  const rounds = [];
  const shared = Math.min(idsA.length, idsB.length);
  for (let i = 0; i < shared; i++) rounds.push([idsA[i], idsB[i]]);

  const aIsLonger = idsA.length > idsB.length;
  const extras = (aIsLonger ? idsA : idsB).slice(shared);
  const shorter = aIsLonger ? idsB : idsA;
  let bag = [];
  for (const extra of extras) {
    if (!bag.length) bag = shuffle(shorter);
    let pickIndex = bag.findIndex((id) => id !== extra);
    if (pickIndex === -1) pickIndex = 0;
    const [opponent] = bag.splice(pickIndex, 1);
    rounds.push(aIsLonger ? [extra, opponent] : [opponent, extra]);
  }
  // A song can't face itself (possible when both albums contain the same recording).
  return rounds.filter(([a, b]) => a !== b);
}

function publicAlbum(row) {
  return {
    collectionId: row.collection_id,
    name: row.name,
    artist: row.artist,
    year: row.release_year,
    artworkUrl: itunes.artworkAt(row.artwork_url, 600),
    appleMusicUrl: row.apple_music_url,
  };
}

function battleState(id) {
  const battle = stmt.battleById.get(id);
  if (!battle) return null;
  const albumA = publicAlbum(stmt.albumById.get(battle.album_a));
  const albumB = publicAlbum(stmt.albumById.get(battle.album_b));
  const score = { a: 0, b: 0 };

  const rounds = stmt.rounds.all(id).map((r) => {
    if (r.winner_id === r.a_id) score.a++;
    else if (r.winner_id === r.b_id) score.b++;
    // Songs show the battle album's cover, even if the song also appears elsewhere.
    const song = (side, album) => ({
      id: r[`${side}_id`],
      title: r[`${side}_title`],
      artist: r[`${side}_artist`],
      album: album.name,
      artworkUrl: album.artworkUrl,
      previewUrl: r[`${side}_preview`],
      appleMusicUrl: r[`${side}_link`],
    });
    return {
      round: r.round,
      matchupId: r.matchup_id,
      winnerId: r.winner_id ?? null,
      songs: [song('a', albumA), song('b', albumB)],
    };
  });

  return { id, albums: [albumA, albumB], score, rounds };
}

// GET /api/albums/search?q=abbey+road
router.get('/albums/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.status(400).json({ error: 'Type at least 2 characters.' });
  if (q.length > 100) return res.status(400).json({ error: 'Search is too long.' });
  try {
    res.json({ albums: await itunes.searchAlbums(q) });
  } catch (err) {
    console.warn(`Album search failed for "${q}": ${err.message}`);
    res.status(502).json({ error: err.message || 'Album search failed.' });
  }
});

// GET /api/albums/:id -> the album and how many songs it has.
// The page calls this as soon as an album is picked, so its tracklist is
// already cached when the battle starts.
router.get('/albums/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Bad album id.' });
  try {
    const result = await itunes.getAlbumTracks(id);
    if (!result) return res.status(404).json({ error: 'Album not found.' });
    res.json({ album: result.album, songCount: result.tracks.length });
  } catch (err) {
    console.warn(`Could not load album ${id}: ${err.message}`);
    res.status(502).json({ error: err.message || 'Could not load the album.' });
  }
});

// POST /api/battles { albumA: collectionId, albumB: collectionId }
router.post('/battles', async (req, res) => {
  const a = Number(req.body?.albumA);
  const b = Number(req.body?.albumB);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a <= 0 || b <= 0) {
    return res.status(400).json({ error: 'Pick two albums.' });
  }
  if (a === b) return res.status(400).json({ error: 'Pick two different albums.' });

  let albumA, albumB;
  try {
    [albumA, albumB] = await Promise.all([itunes.getAlbumTracks(a), itunes.getAlbumTracks(b)]);
  } catch (err) {
    console.warn(`Could not start battle (${a} vs ${b}): ${err.message}`);
    return res.status(502).json({ error: err.message || 'Could not load the albums.' });
  }
  for (const album of [albumA, albumB]) {
    if (!album) return res.status(404).json({ error: 'One of those albums could not be found.' });
    if (!album.tracks.length) {
      return res.status(422).json({ error: `“${album.album.name}” has no songs available.` });
    }
  }

  const id = crypto.randomUUID();
  db.exec('BEGIN IMMEDIATE');
  try {
    const idsFor = ({ album, tracks }) => {
      stmt.upsertAlbum.run(
        album.collectionId, album.name, album.artist, album.artworkUrl, album.year,
        album.appleMusicUrl
      );
      return tracks.map((t) => songIdFor(t, album));
    };
    const rounds = buildRounds(idsFor(albumA), idsFor(albumB));
    if (!rounds.length) throw new Error('These albums have no songs that can face off.');

    stmt.insertBattle.run(id, a, b);
    rounds.forEach(([songA, songB], i) =>
      stmt.insertRound.run(crypto.randomUUID(), songA, songB, id, i + 1)
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    return res.status(500).json({ error: err.message || 'Could not start the battle.' });
  }
  res.status(201).json(battleState(id));
});

// GET /api/battles/:id -> albums, rounds, and the score so far.
router.get('/battles/:id', (req, res) => {
  const state = battleState(req.params.id);
  if (!state) return res.status(404).json({ error: 'Battle not found.' });
  res.json(state);
});

module.exports = { router, buildRounds };
