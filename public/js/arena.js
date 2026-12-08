// Two song cards side by side. Used by random voting and by album battles.
import * as player from './player.js';
import { el, placeholderColors } from './util.js';

const CARD_HTML = `
  <div class="art">
    <img alt="" hidden />
    <div class="art-placeholder" aria-hidden="true">♪</div>
    <button class="play" type="button" aria-label="Play preview" hidden>
      <svg class="icon-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
      <svg class="icon-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z" /></svg>
    </button>
    <div class="progress"><span></span></div>
  </div>
  <button class="pick" type="button" disabled>
    <span class="title">…</span>
    <span class="artist"></span>
  </button>
  <a class="apple" target="_blank" rel="noopener" hidden>Listen on Apple Music ↗</a>`;

export class Arena {
  constructor(container, { onVote, onPreviewError }) {
    this.onVote = onVote;
    this.onPreviewError = onPreviewError || (() => {});
    this.songs = null;
    this.locked = true;
    this.cards = [0, 1].map((side) => this.buildCard(side));
    container.classList.add('arena');
    container.replaceChildren(
      this.cards[0].el,
      el('div', { className: 'vs', textContent: 'VS' }),
      this.cards[1].el
    );
  }

  buildCard(side) {
    const node = el('div', { className: 'card' });
    node.innerHTML = CARD_HTML;
    const q = (s) => node.querySelector(s);
    const card = {
      el: node,
      art: q('.art'),
      img: q('.art img'),
      placeholder: q('.art-placeholder'),
      play: q('.play'),
      progress: q('.progress'),
      bar: q('.progress span'),
      pick: q('.pick'),
      title: q('.title'),
      artist: q('.artist'),
      apple: q('.apple'),
    };
    card.onAudio = (state) => this.renderAudio(card, state);
    card.pick.addEventListener('click', () => this.vote(side));
    // Clicking the artwork votes too, except on the play button.
    card.art.addEventListener('click', (e) => {
      if (!e.target.closest('.play')) this.vote(side);
    });
    card.play.addEventListener('click', () => this.togglePreview(side));
    return card;
  }

  renderAudio(card, state) {
    const playing = !state.stopped && state.playing;
    card.play.classList.toggle('playing', playing);
    card.play.setAttribute('aria-label', playing ? 'Pause preview' : 'Play preview');
    card.progress.classList.toggle('active', !state.stopped);
    if (state.stopped) card.bar.style.width = '0';
    else if (state.progress != null) card.bar.style.width = `${state.progress * 100}%`;
  }

  show(songs) {
    player.stop();
    this.songs = songs;
    songs.forEach((song, i) => this.fill(this.cards[i], song));
    this.cards.forEach((c) => {
      c.el.classList.remove('winner', 'loser');
      c.el.classList.add('ready');
      c.pick.disabled = false;
    });
    this.locked = false;
  }

  fill(c, song) {
    c.title.textContent = song.title;
    c.artist.textContent = song.album ? `${song.artist} · ${song.album}` : song.artist;
    placeholderColors(c.art, song.id);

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

  // Disable voting; optionally highlight the winning side.
  lock(winnerSide = null) {
    this.locked = true;
    this.cards.forEach((c, i) => {
      c.pick.disabled = true;
      c.el.classList.remove('ready');
      if (winnerSide != null) c.el.classList.add(i === winnerSide ? 'winner' : 'loser');
    });
  }

  vote(side) {
    if (this.locked || !this.songs) return;
    this.lock(side);
    player.stop();
    this.onVote(side, this.songs[side]);
  }

  togglePreview(side) {
    const song = this.songs?.[side];
    if (!song?.previewUrl) return;
    player.toggle(song.previewUrl, this.cards[side].onAudio).catch(() => this.onPreviewError());
  }

  // Arrow keys vote, 1 and 2 play previews. Returns true if the key was used.
  handleKey(e) {
    const actions = {
      ArrowLeft: () => this.vote(0),
      ArrowRight: () => this.vote(1),
      1: () => this.togglePreview(0),
      2: () => this.togglePreview(1),
    };
    const action = actions[e.key];
    if (!action) return false;
    e.preventDefault();
    action();
    return true;
  }
}
