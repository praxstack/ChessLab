import test from 'node:test';
import assert from 'node:assert/strict';
import {makerLinks, visibleLinks} from './about-links.js';

test('About page shows only links with a real address, never placeholders', () => {
  const shown = visibleLinks();
  assert.ok(shown.length >= 3);
  assert.ok(shown.every(link => /^https:\/\//.test(link.url)));
  assert.equal(shown.length, makerLinks.filter(link => link.url).length);
  assert.deepEqual(visibleLinks([{id: 'x', url: 'javascript:alert(1)'}, {id: 'y', url: null}, {id: 'z', url: 'mailto:a@b.c'}]), []);
});
