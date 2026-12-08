// hook.js'in bulduklarını eklentinin arka planına iletir.
document.addEventListener('w2g-found', (e) => {
  try {
    chrome.runtime.sendMessage({ type: 'found', item: JSON.parse(e.detail), frameUrl: location.href, top: window === window.top });
  } catch {}
});
