const cards = [...document.querySelectorAll('.card')];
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

// ---------- Voting ----------

async function loadMatchup() {
  busy = true;
  cards.forEach((c) => {
    c.disabled = true;
    c.classList.remove('winner', 'loser');
  });
  try {
    current = await api('/api/matchup');
    current.songs.forEach((song, i) => {
      cards[i].querySelector('.title').textContent = song.title;
      cards[i].querySelector('.artist').textContent = song.artist;
      cards[i].disabled = false;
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
    c.disabled = true;
    c.classList.add(i === side ? 'winner' : 'loser');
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

cards.forEach((card, i) => card.addEventListener('click', () => vote(i)));
document.getElementById('skip').addEventListener('click', () => {
  if (busy) return;
  setStatus('');
  loadMatchup();
});

document.addEventListener('keydown', (e) => {
  if (location.hash.startsWith('#/rankings') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'ArrowLeft') vote(0);
  else if (e.key === 'ArrowRight') vote(1);
  else if (e.key.toLowerCase() === 's' && !busy) {
    setStatus('');
    loadMatchup();
  }
});

// ---------- Rankings ----------

async function loadRankings() {
  const body = document.getElementById('rankings-body');
  try {
    const { totalVotes, songs } = await api('/api/rankings');
    document.getElementById('total-votes').textContent =
      `${totalVotes.toLocaleString()} vote${totalVotes === 1 ? '' : 's'} cast so far`;
    body.replaceChildren(
      ...songs.map((s) => {
        const games = s.wins + s.losses;
        const tr = document.createElement('tr');
        const cells = [
          [s.rank, 'num'],
          [null, ''],
          [s.rating, 'num'],
          [s.wins, 'num'],
          [s.losses, 'num'],
          [games ? `${Math.round((s.wins / games) * 100)}%` : '—', 'num'],
        ];
        for (const [value, cls] of cells) {
          const td = document.createElement('td');
          if (cls) td.className = cls;
          if (value === null) {
            td.textContent = s.title;
            const artist = document.createElement('span');
            artist.className = 'artist';
            artist.textContent = s.artist;
            td.append(artist);
          } else {
            td.textContent = value;
          }
          tr.append(td);
        }
        return tr;
      })
    );
  } catch (err) {
    body.innerHTML = '';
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
  if (view === 'rankings') loadRankings();
  else if (!current) loadMatchup();
}

window.addEventListener('hashchange', route);
route();
