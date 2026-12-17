(() => {
  'use strict';
  const bridge = window.OrbitTerminalBridge;
  if (!bridge) return;
  const terminal = new Terminal({
    cursorBlink: true, fontFamily: 'monospace', fontSize: 14, scrollback: 3000,
    allowProposedApi: false, linkHandler: { activate() {} },
    theme: { background: '#141822', foreground: '#C9D1D9', cursor: '#58A6FF',
      cursorAccent: '#141822', selectionBackground: '#264F78',
      black: '#141822', red: '#F85149', green: '#3FB950', yellow: '#D29922',
      blue: '#58A6FF', magenta: '#BC8CFF', cyan: '#56D4DD', white: '#C9D1D9',
      brightBlack: '#8B949E', brightRed: '#FF7B72', brightGreen: '#56D364', brightYellow: '#E3B341',
      brightBlue: '#79C0FF', brightMagenta: '#D2A8FF', brightCyan: '#76E3EA', brightWhite: '#F0F6FC' }
  });
  const fit = new FitAddon.FitAddon();
  const root = document.getElementById('terminal');
  terminal.loadAddon(fit);
  terminal.open(root);
  let nativePaste = false;
  const send = (bytes) => {
    for (let p = 0; p < bytes.length; p += 8192) {
      bridge.postMessage((nativePaste ? 'p:' : 'i:') + btoa(String.fromCharCode(...bytes.subarray(p, p + 8192))));
    }
  };
  terminal.onData(data => send(new TextEncoder().encode(data)));
  terminal.onBinary(data => send(Uint8Array.from(data, ch => ch.charCodeAt(0) & 255)));
  const encodeClipboard = text => {
    if (typeof text !== 'string' || text.length > 8192) return '-';
    const bytes = new TextEncoder().encode(text);
    return bytes.length <= 8192 ? btoa(String.fromCharCode(...bytes)) : '-';
  };
  root.addEventListener('paste', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.isTrusted && event.clipboardData) {
      bridge.postMessage('v:' + encodeClipboard(event.clipboardData.getData('text/plain')));
    }
  }, true);
  let last = '';
  const report = (cols, rows) => {
    const message = 's:' + cols + ':' + rows;
    if (message !== last) { last = message; bridge.postMessage(message); }
  };
  terminal.onResize(({cols, rows}) => report(cols, rows));
  let queued = false;
  const resize = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; if (root.clientWidth && root.clientHeight) { fit.fit(); report(terminal.cols, terminal.rows); } });
  };
  new ResizeObserver(resize).observe(root);
  window.visualViewport?.addEventListener('resize', resize);
  bridge.onmessage = ({data}) => {
    if (data === 'focus') { terminal.focus(); return; }
    if (typeof data === 'string' && /^copy:\d{1,10}$/.test(data)) {
      const text = terminal.getSelection() || window.getSelection()?.toString() || '';
      bridge.postMessage('c:' + data.slice(5) + ':' + encodeClipboard(text));
      return;
    }
    if (data === 'select-screen') {
      const start = terminal.buffer.active.viewportY;
      terminal.selectLines(start, start + terminal.rows - 1);
      return;
    }
    if (typeof data === 'string' && data.startsWith('paste:') && data.length <= 11000) {
      let text;
      try {
        const bytes = Uint8Array.from(atob(data.slice(6)), ch => ch.charCodeAt(0));
        if (bytes.length > 8192) return;
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch { return; }
      nativePaste = true;
      try { terminal.paste(text); }
      finally { nativePaste = false; }
      return;
    }
    if (typeof data === 'string' && data.startsWith('arrow:')) {
      const m = /^arrow:([ABCD]):([1357])$/.exec(data);
      if (m) bridge.postMessage('k:' + btoa(m[2] !== '1' ? '\x1b[1;' + m[2] + m[1] : '\x1b' +
        (terminal.modes.applicationCursorKeysMode ? 'O' : '[') + m[1]));
      return;
    }
    if (typeof data !== 'string' || !data.startsWith('o:')) return;
    const sep = data.indexOf(':', 2);
    if (sep < 0) return;
    const id = data.slice(2, sep);
    const bytes = Uint8Array.from(atob(data.slice(sep + 1)), ch => ch.charCodeAt(0));
    terminal.write(bytes, () => bridge.postMessage('a:' + id));
  };
  bridge.postMessage('ready');
  resize();
})();
