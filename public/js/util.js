export async function api(path, options) {
  let res;
  try {
    res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(60000),
      ...options,
    });
  } catch (err) {
    throw new Error(
      err.name === 'TimeoutError'
        ? 'The server took too long to answer. Try again.'
        : "Can't reach the server. Is it still running in your terminal?"
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Small helper for building DOM: el('div', { className: 'x' }, [child, 'text'])
export function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// Gives items without album art a stable, distinct gradient instead.
export function placeholderColors(node, id) {
  const hue = (Number(id) * 137) % 360;
  node.style.setProperty('--ph-a', `hsl(${hue} 45% 32%)`);
  node.style.setProperty('--ph-b', `hsl(${(hue + 40) % 360} 40% 16%)`);
}

export function statusLine(node) {
  return (text, isError = false) => {
    node.textContent = text;
    node.classList.toggle('error', isError);
  };
}

// A cover image with a gradient placeholder while it loads or if there is none.
export function thumb(url, id, className = 'thumb') {
  if (url) return el('img', { className, src: url, alt: '', loading: 'lazy' });
  const div = el('div', { className });
  placeholderColors(div, id);
  return div;
}
