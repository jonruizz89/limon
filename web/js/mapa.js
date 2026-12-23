// Limón · mapa de planes en Para ti y Explorar: los mismos planes que la lista (con sus filtros), situados en el mapa.
// En el móvil se cambia entre Lista y Mapa; en el ordenador, la lista a la izquierda y el mapa a la derecha.
// La elección (lista o mapa) vale para las dos pestañas. Usa el mismo Leaflet que «Calle» (loadLeaflet, en calle.js)
// y solo se carga al ver el mapa.

// un mapa por pestaña: «pt» (Para ti) y «ex» (Explorar); sus elementos se llaman pt-map, ex-map…
const MAPAS = { pt: { sec: 'v-parati' }, ex: { sec: 'v-explorar' } };
for (const k in MAPAS) Object.assign(MAPAS[k], { map: null, capa: null, pts: [], key: '', sel: null, hl: null, hlmk: null });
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
const mapaDe = (el) => { const s = el.closest('section.view'); return Object.keys(MAPAS).find(k => s && MAPAS[k].sec === s.id); };
function clicExVista(ev) {
  const b = ev.target.closest('[data-vista]'); if (!b) return false;
  const k = mapaDe(b) || { parati: 'pt', explorar: 'ex' }[state.tab], v = b.dataset.vista;  // (el flotante cambia de vista al pintar)
  store.set(esEscritorio() ? 'exVistaPc' : 'exVista', v);
  track('filtro', null, { k: 'vista', v: v, tab: state.tab });
  Object.values(MAPAS).forEach(m => { m.sel = null; });
  renderAll();
  // en el móvil, al cambiar de vista se va al principio de los resultados (el mapa o la lista, justo debajo de los filtros)
  // (después de pintar: Explorar se pinta un momento más tarde)
  if (k && !esEscritorio()) setTimeout(() => {
    const dest = v === 'mapa' ? $(k + '-mapbox') : $(k + '-main');
    if (!dest || dest.hidden) return;
    const hd = (document.querySelector('header.top') || {}).offsetHeight || 120, y = dest.getBoundingClientRect().top + scrollY - hd - 8;
    if (v === 'mapa' || y < scrollY) window.scrollTo(0, Math.max(0, y));
  }, 80);
  return true;
}
function clicExSel(ev) {
  const x = ev.target.closest('[data-mapsel-x]'); if (!x) return false;
  const k = mapaDe(x); if (k) { MAPAS[k].sel = null; pintaSel(k); }
  return true;
}
// botón flotante del móvil: enseña la otra vista («Mapa» si ves la lista, «Lista» si ves el mapa)
const ICO_LISTA = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>';
const ICO_MAPA = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14"/></svg>';
function pintaFlot(on) {
  const f = $('vflot'); if (!f) return;
  f.hidden = false;
  f.dataset.vista = on ? 'lista' : 'mapa';
  f.innerHTML = on ? ICO_LISTA + 'Lista' : ICO_MAPA + 'Mapa';
}
// lo llaman renderParaTi y renderExplorar con los planes de su lista (ya filtrados): k = «pt» o «ex»
function pintaMapa(res, k = 'ex') {
  const M = MAPAS[k], on = vistaMapa(), pc = esEscritorio();
  if (!$(k + '-map')) return;
  pintaFlot(on);
  document.querySelectorAll(`#${M.sec} [data-vista]`).forEach(b => b.setAttribute('aria-pressed', String((b.dataset.vista === 'mapa') === on)));
  $(M.sec).classList.toggle('conmapa', on);
  $(k + '-mapbox').hidden = !on;
  // en el móvil, el mapa ocupa el sitio de la lista
  $(k + '-main').hidden = on && !pc;
  if (!on) return;
  const vistos = new Set();
  M.pts = res.filter(x => x.e.lat && x.e.lng && !vistos.has(x.e.id) && vistos.add(x.e.id));
  const sin = new Set(res.filter(x => !(x.e.lat && x.e.lng)).map(x => x.e.id)).size;
  $(k + '-mapnote').innerHTML = `<span class="leyenda">${MAPA_TIPOS.filter(t => M.pts.some(x => tipoMapa(x.e) === t)).map(t => `<span><i style="background:${t[2]}"></i>${t[1]}</span>`).join('')}</span>`
    + (sin ? `<span>${sin} ${sin === 1 ? 'plan no tiene' : 'planes no tienen'} sitio en el mapa${pc ? '' : ' (están en la lista)'}.</span>` : '');
  loadLeaflet().then(() => {
    if (!$(k + '-map').offsetWidth) return;  // pestaña oculta: se pinta al volver
    if (!M.map) {
      M.map = L.map(k + '-map', { zoomSnap: 0.5, zoomAnimation: false, scrollWheelZoom: pc }).setView(CENTER, 12);
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Mapa © <a href="https://www.esri.com">Esri</a> y colaboradores' }).addTo(M.map);
      $(k + '-map').classList.toggle('night', dark());
      M.capa = L.layerGroup().addTo(M.map);
      M.map.on('zoomend', () => dibujaPuntos(k));
    }
    M.map.invalidateSize();
    const key = M.pts.map(x => x.e.id).join(',');
    if (key !== M.key) {  // otros filtros: se redibuja y se encuadra; si solo se ha repintado la página, el mapa se queda como estaba
      M.key = key; M.sel = null;
      if (M.pts.length) M.map.fitBounds(encuadre(M.pts.map(x => [x.e.lat, x.e.lng])), { padding: [28, 28], maxZoom: 15 });
      dibujaPuntos(k);
    }
    pintaSel(k);
  }).catch(() => { $(k + '-mapnote').textContent = 'No se ha podido cargar el mapa. Revisa tu conexión.'; });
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
function dibujaPuntos(k) {
  const M = MAPAS[k]; if (!M.map) return;
  M.capa.clearLayers();
  const z = M.map.getZoom(), celdas = new Map();
  for (const x of M.pts) {
    const p = M.map.project([x.e.lat, x.e.lng], z), c = Math.floor(p.x / 60) + ',' + Math.floor(p.y / 60);
    if (!celdas.has(c)) celdas.set(c, []);
    celdas.get(c).push(x);
  }
  for (const g of celdas.values()) {
    const la = g.reduce((s, x) => s + x.e.lat, 0) / g.length, lo = g.reduce((s, x) => s + x.e.lng, 0) / g.length;
    if (g.length === 1) {
      const x = g[0], t = tipoMapa(x.e);
      L.circleMarker([x.e.lat, x.e.lng], { radius: 8, color: '#FFFFFF', weight: 2, fillColor: t[2], fillOpacity: 1 })
        .bindTooltip(esc(x.e.titulo), { direction: 'top', offset: [0, -6] })
        .on('click', () => selecciona(k, g)).addTo(M.capa);
    } else {
      const n = g.length, tam = n < 10 ? 26 : n < 100 ? 32 : 38;
      L.marker([la, lo], { icon: L.divIcon({ className: 'mgrupo', html: `<span>${n}</span>`, iconSize: [tam, tam] }), title: n + ' planes', keyboard: true })
        .on('click', () => {
          const ll = g.map(x => [x.e.lat, x.e.lng]);
          const junto = ll.every(p => Math.abs(p[0] - ll[0][0]) < 2e-4 && Math.abs(p[1] - ll[0][1]) < 2e-4);
          if (junto || z >= 17) selecciona(k, g);  // mismo sitio (una sala con varios planes): se enseñan
          else M.map.fitBounds(ll, { padding: [40, 40], maxZoom: Math.min(z + 3, 18) });
        }).addTo(M.capa);
    }
  }
  if (M.hl) marcaPunto(k, M.hl);
}
// planes de un punto o grupo: sus tarjetas, sobre la parte de abajo del mapa
function selecciona(k, g) { MAPAS[k].sel = g.map(x => x.e.id); track('mapa', null, { n: g.length, tab: state.tab }); pintaSel(k); }
function pintaSel(k) {
  const M = MAPAS[k], box = $(k + '-mapsel'); if (!box) return;
  const lista = (M.sel || []).map(id => M.pts.find(x => x.e.id === id)).filter(Boolean);
  box.hidden = !lista.length;
  if (!lista.length) { box.innerHTML = ''; return; }
  const lugar = lista[0].e.lugar && lista.every(x => x.e.lugar === lista[0].e.lugar) ? lista[0].e.lugar : '';
  box.innerHTML = `<div class="selhead"><b>${lista.length === 1 ? '' : lista.length + ' planes' + (lugar ? ' en ' + esc(lugar) : ' en esta zona')}</b><button class="btnlink" data-mapsel-x aria-label="Cerrar">Cerrar ✕</button></div>`
    + lista.slice(0, 30).map(x => card(x.e, { occ: x.occ })).join('')
    + (lista.length > 30 ? `<p class="note">Y ${lista.length - 30} más: acerca el mapa para verlos.</p>` : '');
}
// en el ordenador, al pasar por una tarjeta de la lista se resalta su punto
function marcaPunto(k, id) {
  const M = MAPAS[k];
  M.hl = id;
  if (M.hlmk) { M.hlmk.remove(); M.hlmk = null; }
  const x = id && M.pts.find(p => p.e.id === id);
  if (!x || !M.map) return;
  M.hlmk = L.circleMarker([x.e.lat, x.e.lng], { radius: 13, color: '#2B2306', weight: 3, fillColor: tipoMapa(x.e)[2], fillOpacity: 1, interactive: false }).addTo(M.map);
}
function iniciaMapa() {
  for (const k in MAPAS) {
    const main = $(k + '-main'); if (!main) continue;
    main.addEventListener('mouseover', ev => {
      if (!MAPAS[k].map || !vistaMapa() || !esEscritorio()) return;
      const c = ev.target.closest('[data-eid]'); const id = c ? c.dataset.eid : null;
      if (id !== MAPAS[k].hl) marcaPunto(k, id);
    });
    main.addEventListener('mouseleave', () => { if (MAPAS[k].hl) marcaPunto(k, null); });
  }
  // al pasar de móvil a ordenador (girar la tableta, cambiar el tamaño de la ventana) cambia la vista
  matchMedia('(min-width: 1024px)').addEventListener('change', () => renderAll());
}
