// Imágenes de los planes: solo de fuentes oficiales o carteles que nos mandan los organizadores (alojados en /img/ev/).
// Uso: node --test engine/tests/app/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app } from './cargar.mjs';

const imgOf = app('2026-12-10T12:00')('imgOf');
const plan = imagen => ({ imagen, cats: [] });

test('imgOf · carteles de organizadores alojados en Limón', () => {
  assert.equal(imgOf(plan('https://limonplanes.com/img/ev/596606-txoko-eguzki-bolas.webp')), 'https://limonplanes.com/img/ev/596606-txoko-eguzki-bolas.webp');
  assert.equal(imgOf(plan('https://pruebas.limonplanes.com/img/ev/1-a.webp')), 'https://pruebas.limonplanes.com/img/ev/1-a.webp');
});

test('imgOf · fuera de /img/ev/ o de webs no oficiales no se muestra', () => {
  assert.equal(imgOf(plan('https://limonplanes.com/og.png')), '');
  assert.equal(imgOf(plan('https://limonplanes.com.evil.com/img/ev/x.webp')), '');
  assert.equal(imgOf(plan('https://www.instagram.com/p/abc/media.jpg')), '');
  assert.equal(imgOf(plan('https://www.bilbao.eus/foto.jpg')), 'https://www.bilbao.eus/foto.jpg');
});
