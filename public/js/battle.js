// Album battles: pick two albums, then vote on their songs round by round.
import { Arena } from './arena.js';
import * as player from './player.js';
import { api, el, statusLine, thumb } from './util.js';

const $ = (id) => document.getElementById(id);
const panes = { setup: $('battle-setup'), play: $('battle-play'), results: $('battle-results') };
const setStatus = statusLine($('battle-status'));
const setSetupStatus = statusLine($('battle-setup-status'));

const arena = new Arena($('battle-arena'), {
  onVote,
  onPreviewError: () => setStatus('Could not play this preview.', true),
});

const picks = [null, null]; // chosen albums, from search results
let battle = null; // battle state from the server
let current = null; // the round being voted on
const skipped = new Set(); // matchup ids skipped in this visit

function showPane(name) {
  for (const [key, node] of Object.entries(panes)) node.hidden = key !== name;
}

// ---------- Setup: two album pickers ----------

function albumMeta(album) {
  const bits = [album.artist];
  if (album.year) bits.push(album.year);
  if (album.songCount != null) bits.push(`${album.songCount} songs`);
  else if (album.trackCount) bits.push(`${album.trackCount} tracks`);
  return bits.join(' · ');
}

function buildPicker(slot) {
  const root = document.querySelector(`.picker[data-slot="${slot}"]`);
  const input = el('input', {
    type: 'search',
    placeholder: slot === 0 ? 'Search for the first album…' : 'Search for the second album…',
    autocomplete: 'off',
  });
  input.setAttribute('aria-label', `Album ${slot + 1}`);
  const results = el('ul', { className: 'album-results' });
  const message = el('p', { className: 'picker-message' });
  const form = el('form', { className: 'album-search' }, [
    input,
    el('button', { type: 'submit', className: 'secondary', textContent: 'Search' }),
  ]);
  const chosen = el('div', { className: 'album-chosen' });
  root.replaceChildren(el('div', { className: 'picker-label', textContent: `Album ${slot + 1}` }), form, message, results, chosen);

  let timer = null;
  let searchId = 0;

  async function search() {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) {
      results.replaceChildren();
      message.textContent = '';
      return;
    }
    const id = ++searchId;
    message.textContent = 'Searching…';
    try {
      const { albums } = await api(`/api/albums/search?q=${encodeURIComponent(q)}`);
      if (id !== searchId) return; // a newer search started meanwhile
      message.textContent = albums.length ? '' : 'No albums found.';
      results.replaceChildren(...albums.map((album) => resultItem(album)));
    } catch (err) {
      if (id === searchId) message.textContent = err.message;
    }
  }

  function resultItem(album) {
    const button = el('button', { type: 'button', className: 'album-option' }, [
      thumb(album.artworkUrl, album.collectionId),
      el('span', { className: 'album-text' }, [
        el('strong', { textContent: album.name }),
        el('span', { textContent: albumMeta(album) }),
      ]),
    ]);
    button.addEventListener('click', () => choose(album));
    return el('li', {}, [button]);
  }

  function choose(album) {
    setSetupStatus('');
    picks[slot] = album;
    render();
    updateStartButton();
    // Load the tracklist now, so starting the battle is quick.
    api(`/api/albums/${album.collectionId}`)
      .then(({ songCount }) => {
        album.songCount = songCount;
        if (picks[slot] === album) render();
      })
      .catch(() => {}); // the battle start will try again and report any problem
  }

  function render() {
    const album = picks[slot];
    form.hidden = message.hidden = results.hidden = !!album;
    chosen.hidden = !album;
    if (!album) return;
    const change = el('button', { type: 'button', className: 'link-btn', textContent: 'Change' });
    change.addEventListener('click', () => {
      picks[slot] = null;
      render();
      updateStartButton();
      input.focus();
    });
    chosen.replaceChildren(
      thumb(album.artworkUrl, album.collectionId, 'chosen-art'),
      el('div', { className: 'album-text' }, [
        el('strong', { textContent: album.name }),
        el('span', { textContent: albumMeta(album) }),
      ]),
      change
    );
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    search();
  });
  // Search as you type, after a pause (iTunes allows only ~20 searches a minute).
  input.addEventListener('input', () => {
    clearTimeout(timer);
    if (input.value.trim().length >= 3) timer = setTimeout(search, 900);
  });

  render();
  return { render };
}

const pickers = [buildPicker(0), buildPicker(1)];
const startButton = $('battle-start');

const SAME_ALBUM = 'Pick two different albums.';

function updateStartButton() {
  if (starting) return;
  const same = picks[0] && picks[1] && picks[0].collectionId === picks[1].collectionId;
  startButton.disabled = !picks[0] || !picks[1] || same;
  // Only manage our own message: an error from a failed start must stay visible.
  const status = $('battle-setup-status');
  if (same) setSetupStatus(SAME_ALBUM, true);
  else if (status.textContent === SAME_ALBUM) setSetupStatus('');
}

let starting = false;

async function startBattle(albumA, albumB) {
  if (starting) return;
  starting = true;
  startButton.disabled = true;
  startButton.textContent = 'Starting battle…';
  setSetupStatus('Loading tracklists…');
  try {
    battle = await api('/api/battles', {
      method: 'POST',
      body: JSON.stringify({ albumA, albumB }),
    });
    skipped.clear();
    setSetupStatus('');
    location.hash = `#/battle/${battle.id}`;
  } catch (err) {
    setSetupStatus(err.message, true);
    showPane('setup');
  } finally {
    starting = false;
    startButton.textContent = 'Start battle';
    updateStartButton();
  }
}

startButton.addEventListener('click', () =>
  startBattle(picks[0].collectionId, picks[1].collectionId)
);

// ---------- Playing ----------

function renderScoreboard() {
  const [a, b] = battle.albums;
  const side = (album, score, cls) =>
    el('div', { className: `score-side ${cls}` }, [
      thumb(album.artworkUrl, album.collectionId, 'score-art'),
      el('div', { className: 'album-text' }, [
        el('strong', { textContent: album.name }),
        el('span', { textContent: album.artist }),
      ]),
      el('div', { className: 'score', textContent: score }),
    ]);
  $('battle-scoreboard').replaceChildren(
    side(a, battle.score.a, 'left'),
    el('div', { className: 'score-dash', textContent: '–' }),
    side(b, battle.score.b, 'right')
  );
}

function nextRound() {
  current = battle.rounds.find((r) => r.winnerId == null && !skipped.has(r.matchupId));
  if (!current) return showResults();
  showPane('play');
  renderScoreboard();
  const done = battle.rounds.filter((r) => r.winnerId != null).length;
  $('battle-round').textContent =
    `Round ${current.round} of ${battle.rounds.length}` + (done ? ` · ${done} decided` : '');
  arena.show(current.songs);
}

async function onVote(side, winner) {
  const round = current;
  try {
    await api('/api/vote', {
      method: 'POST',
      body: JSON.stringify({ matchupId: round.matchupId, winnerId: winner.id }),
    });
    round.winnerId = winner.id;
    battle.score[side === 0 ? 'a' : 'b']++;
    renderScoreboard();
    setStatus(`“${winner.title}” takes round ${round.round}`);
  } catch (err) {
    if (err.status === 409) {
      // Already voted (e.g. in another tab): reload the real state.
      battle = await api(`/api/battles/${battle.id}`).catch(() => battle);
    } else {
      setStatus(err.message, true);
    }
  }
  setTimeout(nextRound, 450);
}

function skip() {
  if (!current || arena.locked) return;
  skipped.add(current.matchupId);
  setStatus(`Skipped round ${current.round}`);
  nextRound();
}

$('battle-skip').addEventListener('click', skip);

// ---------- Results ----------

function showResults() {
  player.stop();
  current = null;
  showPane('results');
  setStatus('');
  const [a, b] = battle.albums;
  const { a: scoreA, b: scoreB } = battle.score;

  let headline;
  if (scoreA === scoreB) headline = `It's a tie, ${scoreA}\u2060–\u2060${scoreB}`;
  else {
    const winner = scoreA > scoreB ? a : b;
    headline = `${winner.name} wins ${Math.max(scoreA, scoreB)}\u2060–\u2060${Math.min(scoreA, scoreB)}`;
  }

  const albumCard = (album, score, won) =>
    el('div', { className: `result-album${won ? ' won' : ''}` }, [
      thumb(album.artworkUrl, album.collectionId, 'result-art'),
      el('strong', { textContent: album.name }),
      el('span', { textContent: album.artist }),
      el('div', { className: 'score', textContent: score }),
    ]);

  $('battle-summary').replaceChildren(
    el('h2', { className: 'headline', textContent: headline }),
    el('div', { className: 'result-albums' }, [
      albumCard(a, scoreA, scoreA > scoreB),
      el('div', { className: 'vs', textContent: 'VS' }),
      albumCard(b, scoreB, scoreB > scoreA),
    ])
  );

  $('battle-round-list').replaceChildren(
    ...battle.rounds.map((r) => {
      const [songA, songB] = r.songs;
      const state = (song) =>
        r.winnerId == null ? '' : r.winnerId === song.id ? 'won' : 'lost';
      return el('li', { className: r.winnerId == null ? 'skipped' : '' }, [
        el('span', { className: 'round-num', textContent: r.round }),
        el('span', { className: `round-song left ${state(songA)}`, textContent: songA.title }),
        el('span', { className: 'round-vs', textContent: r.winnerId == null ? 'skipped' : 'vs' }),
        el('span', { className: `round-song right ${state(songB)}`, textContent: songB.title }),
      ]);
    })
  );

  const left = battle.rounds.filter((r) => r.winnerId == null).length;
  const resume = $('battle-resume');
  resume.hidden = !left;
  resume.textContent = `Play ${left} skipped round${left === 1 ? '' : 's'}`;
}

$('battle-resume').addEventListener('click', () => {
  skipped.clear();
  nextRound();
});
$('battle-rematch').addEventListener('click', () => {
  const [a, b] = battle.albums;
  startBattle(a.collectionId, b.collectionId);
});
$('battle-new').addEventListener('click', () => {
  picks[0] = picks[1] = null;
  pickers.forEach((p) => p.render());
  updateStartButton();
  location.hash = '#/battle';
});

// ---------- View entry points ----------

export async function show(battleId) {
  if (!battleId) {
    showPane('setup');
    return;
  }
  if (battle?.id !== battleId) {
    skipped.clear();
    showPane('play');
    $('battle-round').textContent = 'Loading battle…';
    try {
      battle = await api(`/api/battles/${encodeURIComponent(battleId)}`);
    } catch (err) {
      battle = null;
      showPane('setup');
      setSetupStatus(err.message, true);
      return;
    }
  }
  nextRound();
}

export function handleKey(e) {
  if (panes.play.hidden) return;
  if (arena.handleKey(e)) return;
  if (e.key.toLowerCase() === 's') skip();
}
