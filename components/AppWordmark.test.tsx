import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { AppWordmark } from './AppWordmark';

test('AppWordmark renders the current OrbitSSH name when decorative', () => {
  const markup = renderToStaticMarkup(<AppWordmark className="h-5" />);

  assert.match(markup, />OrbitSSH</);
  assert.match(markup, /aria-hidden="true"/);
  assert.doesNotMatch(markup, /<text/);
  assert.doesNotMatch(markup, /font-family/);
  assert.match(markup, /class="[^"]*h-5"/);
});

test('AppWordmark exposes an accessible product name when requested', () => {
  const markup = renderToStaticMarkup(
    <AppWordmark accessibleLabel="OrbitSSH" className="h-8" />,
  );

  assert.match(markup, /aria-label="OrbitSSH"/);
  assert.match(markup, /role="img"/);
  assert.doesNotMatch(markup, /aria-hidden/);
});
