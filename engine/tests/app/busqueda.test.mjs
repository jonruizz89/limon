// Búsqueda: números con letra o en romanos equivalen a cifras («Dune 3» encuentra «Dune: Parte tres»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from './cargar.mjs';

const busq = app()('busq');
const encuentra = (titulo, q) => q.split(/\s+/).every((w) => busq(titulo).includes(busq(w)));

test('búsqueda · números con letra y romanos', () => {
  assert.ok(encuentra('Estreno en cines: Dune: Parte tres', 'Dune 3'));
  assert.ok(encuentra('Estreno en cines: Dune: Parte tres', 'dune parte 3'));
  assert.ok(encuentra('Rocky II', 'rocky 2'));
  assert.ok(encuentra('Toy Story 5', 'toy story cinco'));
  assert.ok(encuentra('Dune: Parte tres', 'Dune: Parte tres'), 'buscar con letra sigue funcionando');
  assert.ok(!encuentra('Dune: Parte dos', 'Dune 3'));
  assert.equal(busq('Ópera en el Teatro Real'), 'opera en el teatro real', 'quita acentos como antes');
  assert.equal(busq('Vivir la vida'), 'vivir la vida', 'no toca palabras que solo contienen las letras');
});
