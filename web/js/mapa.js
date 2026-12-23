// Limón · mapa de planes en Explorar: los mismos planes que la lista (con sus filtros), situados en el mapa.
// En el móvil se cambia entre Lista y Mapa; en el ordenador, la lista a la izquierda y el mapa a la derecha.
// Usa el mismo Leaflet que «Calle» (loadLeaflet, en calle.js) y solo se carga al ver el mapa.

let EXMAP = null, EXLAYER = null, EXPTS = [], EXKEY = '', EXSEL = null, EXHL = null;
// color del punto según el tipo de plan (el primer grupo que encaja, en este orden)
const MAPA_TIPOS = [
  ['cine', 'Cine', '#F08C00', ['cine']],
  ['escena', 'Escena', '#D6336C', ['escena']],
  ['musica', 'Música', '#4C6EF5', ['musica']],
  ['arte', 'Arte y museos', '#7950F2', ['arte', 'patrimonio']],
  ['familia', 'Familia', '#0CA678', ['familia']],
  ['aire', 'Deporte y aire libre', '#2F9E44', ['deporte', 'naturaleza']],
  ['ciudad', 'Fiestas y ferias', '#E8590C', ['ciudad', 'ferias', 'gastro']],
  ['otros', 'Otros', '#868E96', []]
];
function tipoMapa(e) {
  const gs = e.cats.map(groupOf);
  return MAPA_TIPOS.find(t => !t[3].length || t[3].some(g => gs.includes(g)));
}
const esEscritorio = () => matchMedia('(min-width: 1024px)').matches;
// vista elegida: en el ordenador, con mapa salvo que se haya quitado; en el móvil, lista salvo que se haya elegido el mapa
function vistaMapa() {
  const v = store.get(esEscritorio() ? 'exVistaPc' : 'exVista', esEscritorio() ? 'mapa' : 'lista');
  return v === 'mapa';
}
function clicExVista(ev) {
  const b = ev.target.closest('[data-exvista]'); if (!b) return false;
  store.set(esEscritorio() ? 'exVistaPc' : 'exVista', b.dataset.exvista);
  track('filtro', null, { k: 'vista', v: b.dataset.exvista });
  EXSEL = null; renderExplorar();
  // en el móvil, el mapa a la vista (debajo de los filtros)
  if (!esEscritorio() && b.dataset.exvista === 'mapa') { const hd = (document.querySelector('header.top') || {}).offsetHeight || 120, y = $('ex-count').getBoundingClientRect().top + scrollY - hd - 8; window.scrollTo(0, Math.max(0, y)); }
  return true;
}
function clicExSel(ev) {
  if (ev.target.closest('[data-exsel-x]')) { EXSEL = null; pintaSel(); return true; }
  return false;
}
// lo llama renderExplorar con los planes que salen en la lista (ya filtrados y ordenados)
function pintaMapa(res) {
  const on = vistaMapa(), pc = esEscritorio();
  document.querySelectorAll('[data-exvista]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.exvista === 'mapa') === on)));
  $('v-explorar').classList.toggle('conmapa', on);
  $('ex-mapbox').hidden = !on;
  // en el móvil, el mapa ocupa el sitio de la lista
  $('ex-main').hidden = on && !pc;
  if (!on) return;
  const vistos = new Set();
  EXPTS = res.filter(x => x.e.lat && x.e.lng && !vistos.has(x.e.id) && vistos.add(x.e.id));
  const sin = res.length - EXPTS.length;
  $('ex-mapnote').innerHTML = `<span class="leyenda">${MAPA_TIPOS.filter(t => EXPTS.some(x => tipoMapa(x.e) === t)).map(t => `<span><i style="background:${t[2]}"></i>${t[1]}</span>`).join('')}</span>`
    + (sin ? `<span>${sin} ${sin === 1 ? 'plan no tiene' : 'planes no tienen'} sitio en el mapa${pc ? '' : ' (están en la lista)'}.</span>` : '');
  loadLeaflet().then(() => {
    if (!$('ex-map').offsetWidth) return;  // pestaña oculta: se pinta al volver
    if (!EXMAP) {
      EXMAP = L.map('ex-map', { zoomSnap: 0.5, zoomAnimation: false, scrollWheelZoom: pc }).setView(CENTER, 12);
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Mapa © <a href="https://www.esri.com">Esri</a> y colaboradores' }).addTo(EXMAP);
      $('ex-map').classList.toggle('night', dark());
      EXLAYER = L.layerGroup().addTo(EXMAP);
      EXMAP.on('zoomend', dibujaPuntos);
    }
    EXMAP.invalidateSize();
    const key = EXPTS.map(x => x.e.id).join(',');
    if (key !== EXKEY) {  // otros filtros: se redibuja y se encuadra; si solo se ha repintado la página, el mapa se queda como estaba
      EXKEY = key; EXSEL = null;
      if (EXPTS.length) EXMAP.fitBounds(encuadre(EXPTS.map(x => [x.e.lat, x.e.lng])), { padding: [28, 28], maxZoom: 15 });
      dibujaPuntos();
    }
    pintaSel();
  }).catch(() => { $('ex-mapnote').textContent = 'No se ha podido cargar el mapa. Revisa tu conexión.'; });
}
// encuadre sin los puntos muy alejados (un plan suelto a 80 km no debe alejar todo el mapa)
function encuadre(ll) {
  if (ll.length < 8) return ll;
  const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const la = med(ll.map(p => p[0])), lo = med(ll.map(p => p[1]));
  const d = ll.map(p => Math.hypot(p[0] - la, (p[1] - lo) * 0.75)).sort((x, y) => x - y);
  const lim = d[Math.floor(d.length * 0.9)] * 1.5;
  const dentro = ll.filter(p => Math.hypot(p[0] - la, (p[1] - lo) * 0.75) <= lim);
  return dentro.length ? dentro : ll;
}
// agrupa los planes cercanos en pantalla (celdas de 60 px) para que no se tapen: un círculo con el número
function dibujaPuntos() {
  if (!EXMAP) return;
  EXLAYER.clearLayers();
  const z = EXMAP.getZoom(), celdas = new Map();
  for (const x of EXPTS) {
    const p = EXMAP.project([x.e.lat, x.e.lng], z), k = Math.floor(p.x / 60) + ',' + Math.floor(p.y / 60);
    if (!celdas.has(k)) celdas.set(k, []);
    celdas.get(k).push(x);
  }
  for (const g of celdas.values()) {
    const la = g.reduce((s, x) => s + x.e.lat, 0) / g.length, lo = g.reduce((s, x) => s + x.e.lng, 0) / g.length;
    if (g.length === 1) {
      const x = g[0], t = tipoMapa(x.e);
      L.circleMarker([x.e.lat, x.e.lng], { radius: 8, color: '#FFFFFF', weight: 2, fillColor: t[2], fillOpacity: 1 })
        .bindTooltip(esc(x.e.titulo), { direction: 'top', offset: [0, -6] })
        .on('click', () => selecciona(g)).addTo(EXLAYER);
    } else {
      const n = g.length, tam = n < 10 ? 26 : n < 100 ? 32 : 38;
      L.marker([la, lo], { icon: L.divIcon({ className: 'mgrupo', html: `<span>${n}</span>`, iconSize: [tam, tam] }), title: n + ' planes', keyboard: true })
        .on('click', () => {
          const ll = g.map(x => [x.e.lat, x.e.lng]);
          const junto = ll.every(p => Math.abs(p[0] - ll[0][0]) < 2e-4 && Math.abs(p[1] - ll[0][1]) < 2e-4);
          if (junto || z >= 17) selecciona(g);  // mismo sitio (una sala con varios planes): se enseñan
          else EXMAP.fitBounds(ll, { padding: [40, 40], maxZoom: Math.min(z + 3, 18) });
        }).addTo(EXLAYER);
    }
  }
  if (EXHL) marcaPunto(EXHL);
}
// planes de un punto o grupo: sus tarjetas, sobre la parte de abajo del mapa
function selecciona(g) { EXSEL = g.map(x => x.e.id); track('mapa', null, { n: g.length }); pintaSel(); }
function pintaSel() {
  const box = $('ex-mapsel'); if (!box) return;
  const lista = (EXSEL || []).map(id => EXPTS.find(x => x.e.id === id)).filter(Boolean);
  box.hidden = !lista.length;
  if (!lista.length) { box.innerHTML = ''; return; }
  const lugar = lista[0].e.lugar && lista.every(x => x.e.lugar === lista[0].e.lugar) ? lista[0].e.lugar : '';
  box.innerHTML = `<div class="selhead"><b>${lista.length === 1 ? '' : lista.length + ' planes' + (lugar ? ' en ' + esc(lugar) : ' en esta zona')}</b><button class="btnlink" data-exsel-x aria-label="Cerrar">Cerrar ✕</button></div>`
    + lista.slice(0, 30).map(x => card(x.e, { occ: x.occ })).join('')
    + (lista.length > 30 ? `<p class="note">Y ${lista.length - 30} más: acerca el mapa para verlos.</p>` : '');
}
// en el ordenador, al pasar por una tarjeta de la lista se resalta su punto
let EXHLMK = null;
function marcaPunto(id) {
  EXHL = id;
  if (EXHLMK) { EXHLMK.remove(); EXHLMK = null; }
  const x = id && EXPTS.find(p => p.e.id === id);
  if (!x || !EXMAP) return;
  EXHLMK = L.circleMarker([x.e.lat, x.e.lng], { radius: 13, color: '#2B2306', weight: 3, fillColor: tipoMapa(x.e)[2], fillOpacity: 1, interactive: false }).addTo(EXMAP);
}
function iniciaMapa() {
  $('ex-main').addEventListener('mouseover', ev => {
    if (!EXMAP || !vistaMapa() || !esEscritorio()) return;
    const c = ev.target.closest('[data-eid]'); const id = c ? c.dataset.eid : null;
    if (id !== EXHL) marcaPunto(id);
  });
  $('ex-main').addEventListener('mouseleave', () => { if (EXHL) marcaPunto(null); });
  // al pasar de móvil a ordenador (girar la tableta, cambiar el tamaño de la ventana) cambia la vista
  matchMedia('(min-width: 1024px)').addEventListener('change', () => { if (state.tab === 'explorar') renderExplorar(); });
}
