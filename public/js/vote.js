// Random head-to-head voting across every song.
import { Arena } from './arena.js';
import { api, statusLine } from './util.js';

const setStatus = statusLine(document.getElementById('vote-status'));
const arena = new Arena(document.getElementById('vote-arena'), {
  onVote,
  onPreviewError: () => setStatus('Could not play this preview.', true),
});
let matchup = null;
let loading = false;

async function next() {
  if (loading) return;
  loading = true;
  arena.lock();
  try {
    matchup = await api('/api/matchup');
    arena.show(matchup.songs);
  } catch (err) {
    setStatus(err.message, true);
  } finally {
    loading = false;
  }
}

async function onVote(side, winner) {
  try {
    const result = await api('/api/vote', {
      method: 'POST',
      body: JSON.stringify({ matchupId: matchup.matchupId, winnerId: winner.id }),
    });
    setStatus(`“${winner.title}” +${result.change} → ${result.winner.rating}`);
  } catch (err) {
    setStatus(err.message, true);
  }
  setTimeout(next, 450);
}

function skip() {
  if (loading || arena.locked) return;
  setStatus('');
  next();
}

document.getElementById('vote-skip').addEventListener('click', skip);

export function show() {
  if (!matchup) next();
}

export function handleKey(e) {
  if (arena.handleKey(e)) return;
  if (e.key.toLowerCase() === 's') skip();
}
