const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'songs.db');
const SEED_PATH = path.join(__dirname, 'songs.json');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS songs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    artist     TEXT    NOT NULL,
    rating     REAL    NOT NULL DEFAULT 1500,
    wins       INTEGER NOT NULL DEFAULT 0,
    losses     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (title, artist)
  );

  -- A matchup is issued by the server; it can be voted on exactly once.
  -- This stops clients from voting on arbitrary pairs or replaying a vote.
  CREATE TABLE IF NOT EXISTS matchups (
    id         TEXT PRIMARY KEY,
    song_a     INTEGER NOT NULL REFERENCES songs(id),
    song_b     INTEGER NOT NULL REFERENCES songs(id),
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    voted_at   TEXT
  );

  -- Full vote history, so rankings can be recomputed with a different algorithm later.
  CREATE TABLE IF NOT EXISTS votes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    matchup_id TEXT    NOT NULL REFERENCES matchups(id),
    winner_id  INTEGER NOT NULL REFERENCES songs(id),
    loser_id   INTEGER NOT NULL REFERENCES songs(id),
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Albums used in album battles (from iTunes).
  CREATE TABLE IF NOT EXISTS albums (
    collection_id   INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,
    artist          TEXT NOT NULL,
    artwork_url     TEXT,
    release_year    INTEGER,
    apple_music_url TEXT
  );

  -- An album battle: the songs of album A against the songs of album B.
  -- Each round is a row in matchups with battle_id set.
  CREATE TABLE IF NOT EXISTS battles (
    id         TEXT PRIMARY KEY,
    album_a    INTEGER NOT NULL REFERENCES albums(collection_id),
    album_b    INTEGER NOT NULL REFERENCES albums(collection_id),
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// Columns added after the first release. ALTER TABLE keeps existing databases (and votes).
function addMissingColumns(table, columns) {
  const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [col, type] of Object.entries(columns)) {
    if (!existing.has(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  }
}

addMissingColumns('songs', {
  album: 'TEXT',
  artwork_url: 'TEXT',
  preview_url: 'TEXT',
  apple_music_url: 'TEXT',
  itunes_track_id: 'INTEGER',
  itunes_override: 'INTEGER', // optional "itunesId" from songs.json to force a specific track
  // NULL = not looked up yet, 'found', 'not_found', or 'error' (retried on next start)
  lookup_status: 'TEXT',
  looked_up_at: 'TEXT',
});

addMissingColumns('matchups', {
  battle_id: 'TEXT REFERENCES battles(id)', // set for album-battle rounds
  round: 'INTEGER', // 1-based round number within the battle
});

db.exec(`
  CREATE INDEX IF NOT EXISTS songs_itunes_track ON songs(itunes_track_id);
  CREATE INDEX IF NOT EXISTS matchups_battle ON matchups(battle_id, round);
  CREATE INDEX IF NOT EXISTS votes_matchup ON votes(matchup_id);
`);

// Insert any songs from songs.json that aren't in the database yet.
// Safe to run on every start: existing songs keep their ratings.
// Changing a song's "itunesId" in songs.json makes it get looked up again.
function seed() {
  const songs = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const insert = db.prepare('INSERT OR IGNORE INTO songs (title, artist) VALUES (?, ?)');
  const setOverride = db.prepare(`
    UPDATE songs SET itunes_override = ?, lookup_status = NULL
    WHERE title = ? AND artist = ? AND itunes_override IS NOT ?
  `);
  db.exec('BEGIN');
  try {
    for (const s of songs) {
      const title = s.title.trim();
      const artist = s.artist.trim();
      const override = s.itunesId ? Number(s.itunesId) : null;
      insert.run(title, artist);
      setOverride.run(override, title, artist, override);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

seed();

module.exports = db;
