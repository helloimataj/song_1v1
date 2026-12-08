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

// If anything unexpected breaks, say so on the page instead of silently doing nothing.
function showError(message) {
  let toast = document.getElementById('error-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'error-toast';
    toast.setAttribute('role', 'alert');
    document.body.append(toast);
  }
  toast.textContent = `Something went wrong: ${message}. Try reloading the page.`;
  toast.hidden = false;
  clearTimeout(showError.timer);
  showError.timer = setTimeout(() => (toast.hidden = true), 10000);
}
window.addEventListener('error', (e) => showError(e.message || 'unknown error'));
window.addEventListener('unhandledrejection', (e) => showError(e.reason?.message || String(e.reason)));

window.addEventListener('hashchange', route);
route();
