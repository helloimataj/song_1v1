// Fills in album art and preview clips from iTunes for songs that don't have them yet.
// Runs in the background; the app works normally (with placeholder art) meanwhile.

const db = require('./db');
const itunes = require('./itunes');

const pending = db.prepare(`
  SELECT id, title, artist, itunes_override FROM songs
  WHERE lookup_status IS NULL OR lookup_status = 'error'
  ORDER BY id
`);
const saveFound = db.prepare(`
  UPDATE songs SET
    itunes_track_id = ?, album = ?, artwork_url = ?, preview_url = ?, apple_music_url = ?,
    lookup_status = 'found', looked_up_at = datetime('now')
  WHERE id = ?
`);
const saveStatus = db.prepare(
  "UPDATE songs SET lookup_status = ?, looked_up_at = datetime('now') WHERE id = ?"
);

let running = false;

async function enrichPendingSongs() {
  if (running) return;
  running = true;
  try {
    const songs = pending.all();
    if (songs.length) console.log(`Looking up ${songs.length} song(s) on iTunes…`);
    for (const song of songs) {
      try {
        const info = song.itunes_override
          ? await itunes.lookupTrack(song.itunes_override)
          : await itunes.findSong(song.title, song.artist);
        if (info) {
          saveFound.run(
            info.itunesTrackId, info.album, info.artworkUrl, info.previewUrl, info.appleMusicUrl,
            song.id
          );
        } else {
          saveStatus.run('not_found', song.id);
          console.warn(`  No iTunes match for "${song.title}" by ${song.artist}`);
        }
      } catch (err) {
        saveStatus.run('error', song.id);
        console.warn(`  iTunes lookup failed for "${song.title}": ${err.message}`);
      }
    }
    if (songs.length) console.log('iTunes lookups finished.');
  } finally {
    running = false;
  }
}

module.exports = { enrichPendingSongs };
