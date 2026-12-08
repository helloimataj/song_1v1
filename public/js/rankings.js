// The all-time song leaderboard.
import { api, el, thumb } from './util.js';

const body = document.getElementById('rankings-body');
const total = document.getElementById('total-votes');

function row(s) {
  const games = s.wins + s.losses;
  const num = (value) => el('td', { className: 'num', textContent: value });
  return el('tr', {}, [
    num(s.rank),
    el('td', {}, [
      el('div', { className: 'song-cell' }, [
        thumb(s.artworkUrl, s.id),
        el('div', {}, [s.title, el('span', { className: 'artist', textContent: s.artist })]),
      ]),
    ]),
    num(s.rating),
    num(s.wins),
    num(s.losses),
    num(games ? `${Math.round((s.wins / games) * 100)}%` : '—'),
  ]);
}

export async function show() {
  try {
    const { totalVotes, songs } = await api('/api/rankings');
    total.textContent = `${totalVotes.toLocaleString()} vote${totalVotes === 1 ? '' : 's'} cast so far`;
    body.replaceChildren(...songs.map(row));
  } catch (err) {
    body.replaceChildren();
    total.textContent = err.message;
  }
}
