// Tests des rapports de veille : format envoyé par l'agent, limites, échéance hebdomadaire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../app/lib/reports-core.js');

test('un rapport sans résumé est refusé', () => {
  assert.throws(() => core.normalize({ decisions: [] }), /summary/);
});

test('les décisions sont nettoyées et bornées', () => {
  const r = core.normalize({
    summary: '  Deux   décisions  ',
    decisions: [
      { title: 'Passer mORTEX à Vortex 2.12', family: 'skyrim', label: 'mORTEX', effort: 3, details: ['a', '', 'b', 'c', 'd'], link: { url: 'https://github.com/x' } },
      { title: 'Autre', family: 'inconnue', effort: 9, link: { url: 'javascript:alert(1)' } },
    ],
    quiet: ['rien', ''],
  });
  assert.equal(r.summary, 'Deux décisions');
  assert.equal(r.decisions[0].effort, 3);
  assert.deepEqual(r.decisions[0].details, ['a', 'b', 'c']);
  assert.equal(r.decisions[0].link.label, 'https://github.com/x');
  assert.equal(r.decisions[0].answer, null);
  assert.equal(r.decisions[1].family, 'other');
  assert.equal(r.decisions[1].effort, 2);
  assert.equal(r.decisions[1].link, null);
  assert.deepEqual(r.quiet, ['rien']);
});

test('les identifiants de décision restent uniques', () => {
  const r = core.normalize({ summary: 's', decisions: [{ id: 'x', title: 'a', family: 'toolkit' }, { id: 'x', title: 'b', family: 'toolkit' }] });
  assert.notEqual(r.decisions[0].id, r.decisions[1].id);
});

test('échéance : demandé, premier, hebdomadaire', () => {
  const now = Date.now();
  assert.equal(core.due({ last: now, unread: 0, requested: now }), 'requested');
  assert.equal(core.due({ last: 0, unread: 5 }), 'first');
  assert.equal(core.due({ last: now - 8 * 864e5, unread: 5, now }), 'weekly');
  assert.equal(core.due({ last: now - 2 * 864e5, unread: 5, now }), '');
  assert.equal(core.due({ last: 0, unread: 0 }), '');
});
