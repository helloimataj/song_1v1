// Hash router: #/ (vote), #/rankings, #/battle, #/battle/<id>
import * as player from './player.js';
import * as vote from './vote.js';
import * as rankings from './rankings.js';
import * as battle from './battle.js';

const views = { vote, rankings, battle };
let active = null;

function route() {
  const [, name, arg] = location.hash.split('/'); // "#/battle/abc" -> ["#", "battle", "abc"]
  const view = name in views ? name : 'vote';
  if (view !== active) player.stop();
  active = view;

  for (const key of Object.keys(views)) {
    document.getElementById(`${key}-view`).hidden = key !== view;
  }
  document.querySelectorAll('nav a').forEach((a) =>
    a.classList.toggle('active', a.dataset.view === view)
  );
  views[view].show(arg ? decodeURIComponent(arg) : undefined);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest('input, textarea, select')) return; // typing in a search box
  views[active]?.handleKey?.(e);
});

window.addEventListener('hashchange', route);
route();
