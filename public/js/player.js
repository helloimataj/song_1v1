// One shared audio element, so only one preview plays at a time.

const audio = new Audio();
audio.preload = 'none';
let current = null; // { url, onState }

function emit(state) {
  current?.onState(state);
}

audio.addEventListener('play', () => emit({ playing: true }));
audio.addEventListener('pause', () => emit({ playing: false }));
audio.addEventListener('timeupdate', () => {
  if (audio.duration) emit({ playing: !audio.paused, progress: audio.currentTime / audio.duration });
});
audio.addEventListener('ended', () => stop());

// Play `url`, or pause/resume it if it is already the current clip.
// onState receives { playing, progress } updates, and { stopped: true } at the end.
export function toggle(url, onState) {
  if (current && current.url === url && current.onState === onState) {
    if (audio.paused) audio.play();
    else audio.pause();
    return Promise.resolve();
  }
  stop();
  current = { url, onState };
  audio.src = url;
  return audio.play().catch((err) => {
    stop();
    throw err;
  });
}

export function stop() {
  if (!current) return;
  const { onState } = current;
  current = null;
  audio.pause();
  onState({ stopped: true });
}
