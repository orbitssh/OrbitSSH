const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { connectLive, registerLiveSync } = require('./orbitLiveSync.cjs');

test('live channel uses the fixed secure endpoint and proxy, ignores unexpected data, and stops on revocation', async () => {
  const events = [];
  const agent = {};
  let socket;
  class FakeSocket extends EventEmitter {
    constructor(url, options) { super(); socket = this; this.url = url; this.options = options; }
    terminate() { this.emit('close', 1006); }
  }
  const stop = connectLive('fixture', hint => events.push(hint), { Socket: FakeSocket, agent: async () => agent });
  try {
    await Promise.resolve();
    assert.equal(socket.url, 'wss://orbitssh.com/api/sync/desktop/v1/events');
    assert.equal(socket.options.headers.Authorization, 'Bearer fixture');
    assert.equal(socket.options.followRedirects, false);
    assert.equal(socket.options.agent, agent);
    socket.emit('open');
    socket.emit('message', 'ready');
    socket.emit('message', 'unknown');
    socket.emit('message', 'vault', true);
    socket.emit('message', 'teams');
    socket.emit('close', 4001);
    socket.emit('message', 'vault');
    assert.deepEqual(events, ['ready', 'teams', 'expired']);
  } finally { stop(); }
});

test('shared subscriptions reject untrusted frames and are cleared when windows close', async () => {
  let handle, lock;
  let opens = 0;
  registerLiveSync({handle: (_name, fn) => { handle = fn; }}, {
    subscribeLock(fn) { lock = fn; }, isTrustedWindow: (_sender, url) => url === 'app://netcatty/',
  }, () => { opens++; return new Promise(() => {}); });
  const frame = {url:'app://netcatty/'};
  const main = Object.assign(new EventEmitter(), {mainFrame:frame});
  const settings = Object.assign(new EventEmitter(), {mainFrame:frame});
  const id = '11111111-1111-1111-1111-111111111111';
  assert.equal(handle({sender:main,senderFrame:{...frame}}, id, 'fixture'), false);
  assert.equal(handle({sender:main,senderFrame:frame}, id, 'fixture'), true);
  assert.equal(handle({sender:settings,senderFrame:frame}, id, 'fixture'), true);
  assert.equal(opens, 1);
  lock({locked:true});
  main.emit('destroyed');
  lock({locked:false});
  assert.equal(opens, 2);
  settings.emit('render-process-gone');
  lock({locked:false});
  assert.equal(opens, 2);
});
