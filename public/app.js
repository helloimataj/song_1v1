const cards = [...document.querySelectorAll('.card')].map((el) => ({
  el,
  img: el.querySelector('.art img'),
  placeholder: el.querySelector('.art-placeholder'),
  play: el.querySelector('.play'),
  progress: el.querySelector('.progress'),
  bar: el.querySelector('.progress span'),
  pick: el.querySelector('.pick'),
  title: el.querySelector('.title'),
  artist: el.querySelector('.artist'),
  apple: el.querySelector('.apple'),
}));
const statusEl = document.getElementById('status');
let current = null; // { matchupId, songs: [a, b] }
let busy = false;

async function api(path, options) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

// Gives songs without album art a stable, distinct gradient instead.
function placeholderColors(el, id) {
  const hue = (id * 137) % 360;
  el.style.setProperty('--ph-a', `hsl(${hue} 45% 32%)`);
  el.style.setProperty('--ph-b', `hsl(${(hue + 40) % 360} 40% 16%)`);
}

// ---------- Preview audio (one clip at a time) ----------

const audio = new Audio();
audio.preload = 'none';
let playingSide = null;

function resetPlayButtons() {
  cards.forEach((c) => {
    c.play.classList.remove('playing');
    c.play.setAttribute('aria-label', 'Play preview');
    c.progress.classList.remove('active');
    c.bar.style.width = '0';
  });
}

function stopPreview() {
  audio.pause();
  playingSide = null;
  resetPlayButtons();
}

function togglePreview(side) {
  const song = current?.songs[side];
  if (!song?.previewUrl) return;
  if (playingSide === side) {
    if (audio.paused) audio.play();
    else audio.pause();
    return;
  }
  stopPreview();
  playingSide = side;
  audio.src = song.previewUrl;
  audio.play().catch(() => {
    setStatus('Could not play this preview.', true);
    stopPreview();
  });
}

audio.addEventListener('play', () => {
  const c = cards[playingSide];
  if (!c) return;
  c.play.classList.add('playing');
  c.play.setAttribute('aria-label', 'Pause preview');
  c.progress.classList.add('active');
});
audio.addEventListener('pause', () => {
  const c = cards[playingSide];
  if (!c) return;
  c.play.classList.remove('playing');
  c.play.setAttribute('aria-label', 'Play preview');
});
audio.addEventListener('timeupdate', () => {
  const c = cards[playingSide];
  if (c && audio.duration) c.bar.style.width = `${(audio.currentTime / audio.duration) * 100}%`;
});
audio.addEventListener('ended', stopPreview);

// ---------- Voting ----------

function showSong(c, song) {
  c.title.textContent = song.title;
  c.artist.textContent = song.album ? `${song.artist} · ${song.album}` : song.artist;
  placeholderColors(c.el.querySelector('.art'), song.id);

  c.img.hidden = true;
  c.placeholder.hidden = false;
  if (song.artworkUrl) {
    c.img.onload = () => {
      c.img.hidden = false;
      c.placeholder.hidden = true;
    };
    c.img.src = song.artworkUrl;
    c.img.alt = `Album art for ${song.title}`;
  } else {
    c.img.removeAttribute('src');
    c.img.alt = '';
  }

  c.play.hidden = !song.previewUrl;
  c.apple.hidden = !song.appleMusicUrl;
  if (song.appleMusicUrl) c.apple.href = song.appleMusicUrl;
}

async function loadMatchup() {
  busy = true;
  stopPreview();
  cards.forEach((c) => {
    c.pick.disabled = true;
    c.el.classList.remove('winner', 'loser', 'ready');
  });
  try {
    current = await api('/api/matchup');
    current.songs.forEach((song, i) => showSong(cards[i], song));
    cards.forEach((c) => {
      c.pick.disabled = false;
      c.el.classList.add('ready');
    });
    busy = false;
  } catch (err) {
    setStatus(err.message, true);
  }
}

async function vote(side) {
  if (busy || !current) return;
  busy = true;
  const winner = current.songs[side];
  cards.forEach((c, i) => {
    c.pick.disabled = true;
    c.el.classList.remove('ready');
    c.el.classList.add(i === side ? 'winner' : 'loser');
  });
  try {
    const result = await api('/api/vote', {
      method: 'POST',
      body: JSON.stringify({ matchupId: current.matchupId, winnerId: winner.id }),
    });
    setStatus(`“${winner.title}” +${result.change} → ${result.winner.rating}`);
  } catch (err) {
    setStatus(err.message, true);
  }
  setTimeout(loadMatchup, 450);
}

function skip() {
  if (busy) return;
  setStatus('');
  loadMatchup();
}

cards.forEach((c, i) => {
  c.pick.addEventListener('click', () => vote(i));
  // Clicking the artwork votes too, except on the play button.
  c.el.querySelector('.art').addEventListener('click', (e) => {
    if (!e.target.closest('.play')) vote(i);
  });
  c.play.addEventListener('click', () => togglePreview(i));
});
document.getElementById('skip').addEventListener('click', skip);

document.addEventListener('keydown', (e) => {
  if (location.hash.startsWith('#/rankings') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowLeft') vote(0);
  else if (e.key === 'ArrowRight') vote(1);
  else if (e.key === '1') togglePreview(0);
  else if (e.key === '2') togglePreview(1);
  else if (e.key.toLowerCase() === 's') skip();
});

// ---------- Rankings ----------

function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function songCell(s) {
  let thumb;
  if (s.artworkUrl) {
    thumb = el('img', { className: 'thumb', src: s.artworkUrl, alt: '', loading: 'lazy' });
  } else {
    thumb = el('div', { className: 'thumb' });
    placeholderColors(thumb, s.id);
  }
  return el('td', {}, [
    el('div', { className: 'song-cell' }, [
      thumb,
      el('div', {}, [s.title, el('span', { className: 'artist', textContent: s.artist })]),
    ]),
  ]);
}

async function loadRankings() {
  const body = document.getElementById('rankings-body');
  try {
    const { totalVotes, songs } = await api('/api/rankings');
    document.getElementById('total-votes').textContent =
      `${totalVotes.toLocaleString()} vote${totalVotes === 1 ? '' : 's'} cast so far`;
    body.replaceChildren(
      ...songs.map((s) => {
        const games = s.wins + s.losses;
        const num = (value) => el('td', { className: 'num', textContent: value });
        return el('tr', {}, [
          num(s.rank),
          songCell(s),
          num(s.rating),
          num(s.wins),
          num(s.losses),
          num(games ? `${Math.round((s.wins / games) * 100)}%` : '—'),
        ]);
      })
    );
  } catch (err) {
    body.replaceChildren();
    document.getElementById('total-votes').textContent = err.message;
  }
}

// ---------- Routing ----------

function route() {
  const view = location.hash.startsWith('#/rankings') ? 'rankings' : 'vote';
  document.getElementById('vote-view').hidden = view !== 'vote';
  document.getElementById('rankings-view').hidden = view !== 'rankings';
  document.querySelectorAll('nav a').forEach((a) =>
    a.classList.toggle('active', a.dataset.view === view)
  );
  if (view === 'rankings') {
    stopPreview();
    loadRankings();
  } else if (!current) {
    loadMatchup();
  }
}

window.addEventListener('hashchange', route);
route();
