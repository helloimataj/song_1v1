const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const db = require('./db');
const { artworkAt } = require('./itunes');
const { enrichPendingSongs } = require('./enrich');
const battles = require('./battles');

const PORT = process.env.PORT || 3000;
const K_FACTOR = 32; // how much one vote can move a rating

const app = express();
app.use(express.json());
// "no-cache" makes browsers check for a newer file each time (cheap, thanks to ETags),
// so an updated app is never mixed with old cached JavaScript.
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
  })
);
app.use('/api', battles.router);

const stmt = {
  pickLeastPlayed: db.prepare(`
    SELECT id FROM songs
    ORDER BY (wins + losses) + ABS(RANDOM() % 5) ASC
    LIMIT 1
  `),
  pickOpponent: db.prepare('SELECT id FROM songs WHERE id != ? ORDER BY RANDOM() LIMIT 1'),
  songById: db.prepare(`
    SELECT id, title, artist, album, artwork_url, preview_url, apple_music_url
    FROM songs WHERE id = ?
  `),
  ratingById: db.prepare('SELECT rating FROM songs WHERE id = ?'),
  insertMatchup: db.prepare('INSERT INTO matchups (id, song_a, song_b) VALUES (?, ?, ?)'),
  matchupById: db.prepare('SELECT * FROM matchups WHERE id = ?'),
  claimMatchup: db.prepare(
    "UPDATE matchups SET voted_at = datetime('now') WHERE id = ? AND voted_at IS NULL"
  ),
  insertVote: db.prepare('INSERT INTO votes (matchup_id, winner_id, loser_id) VALUES (?, ?, ?)'),
  applyWin: db.prepare('UPDATE songs SET rating = ?, wins = wins + 1 WHERE id = ?'),
  applyLoss: db.prepare('UPDATE songs SET rating = ?, losses = losses + 1 WHERE id = ?'),
  leaderboard: db.prepare(`
    SELECT id, title, artist, artwork_url, rating, wins, losses
    FROM songs
    ORDER BY rating DESC, wins DESC, title ASC
  `),
  totalVotes: db.prepare('SELECT COUNT(*) AS n FROM votes'),
  purgeStale: db.prepare(
    `DELETE FROM matchups
     WHERE voted_at IS NULL AND battle_id IS NULL AND created_at < datetime('now', '-1 day')`
  ),
};

function eloUpdate(winnerRating, loserRating) {
  const expectedWin = 1 / (1 + 10 ** ((loserRating - winnerRating) / 400));
  const delta = K_FACTOR * (1 - expectedWin);
  return { winner: winnerRating + delta, loser: loserRating - delta };
}

// Shape a song row for the matchup screen.
function publicSong(row) {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    artworkUrl: artworkAt(row.artwork_url, 600),
    previewUrl: row.preview_url,
    appleMusicUrl: row.apple_music_url,
  };
}

// GET /api/matchup -> two songs plus a one-time matchup id to vote with.
app.get('/api/matchup', (req, res) => {
  const first = stmt.pickLeastPlayed.get();
  const second = first && stmt.pickOpponent.get(first.id);
  if (!second) return res.status(409).json({ error: 'Need at least two songs.' });

  // Randomise which side each song appears on.
  const [a, b] = Math.random() < 0.5 ? [first.id, second.id] : [second.id, first.id];
  const id = crypto.randomUUID();
  stmt.insertMatchup.run(id, a, b);

  res.json({ matchupId: id, songs: [a, b].map((id) => publicSong(stmt.songById.get(id))) });
});

// POST /api/vote { matchupId, winnerId } -> records the vote and updates ratings.
app.post('/api/vote', (req, res) => {
  const { matchupId, winnerId } = req.body || {};
  const matchup = typeof matchupId === 'string' && stmt.matchupById.get(matchupId);
  if (!matchup) return res.status(404).json({ error: 'Unknown matchup.' });

  const winner = Number(winnerId);
  if (winner !== matchup.song_a && winner !== matchup.song_b) {
    return res.status(400).json({ error: 'Winner must be one of the two songs.' });
  }
  const loser = winner === matchup.song_a ? matchup.song_b : matchup.song_a;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (stmt.claimMatchup.run(matchupId).changes === 0) {
      db.exec('ROLLBACK');
      return res.status(409).json({ error: 'This matchup was already voted on.' });
    }
    const before = {
      winner: stmt.ratingById.get(winner).rating,
      loser: stmt.ratingById.get(loser).rating,
    };
    const after = eloUpdate(before.winner, before.loser);
    stmt.applyWin.run(after.winner, winner);
    stmt.applyLoss.run(after.loser, loser);
    stmt.insertVote.run(matchupId, winner, loser);
    db.exec('COMMIT');

    res.json({
      ok: true,
      change: Math.round(after.winner - before.winner),
      winner: { id: winner, rating: Math.round(after.winner) },
      loser: { id: loser, rating: Math.round(after.loser) },
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Could not record vote.' });
  }
});

// GET /api/rankings -> every song, best first.
app.get('/api/rankings', (req, res) => {
  const songs = stmt.leaderboard.all().map(({ artwork_url, ...s }, i) => ({
    rank: i + 1,
    ...s,
    artworkUrl: artworkAt(artwork_url, 100),
    rating: Math.round(s.rating),
  }));
  res.json({ totalVotes: stmt.totalVotes.get().n, songs });
});

// Malformed JSON and other unexpected errors: answer with JSON, not an HTML stack trace.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong.' : 'Bad request.' });
});

// Clear out random matchups that were shown but never voted on (battle rounds are kept).
setInterval(() => stmt.purgeStale.run(), 60 * 60 * 1000).unref();

app.listen(PORT, () => {
  console.log(`Song 1v1 running at http://localhost:${PORT}`);
  // Fetch album art and previews for any songs that don't have them yet.
  enrichPendingSongs().catch((err) => console.error('iTunes lookups stopped:', err));
});
