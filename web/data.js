// Limón (antes Bureo) · carga de datos desde Supabase y sincronización de la cuenta
(function () {
  // instalar la app: el navegador avisa una vez y muy pronto; se guarda para ofrecerlo desde la app cuando toque
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__limonInstall = e; window.dispatchEvent(new Event('limon-install')); });
  const C = window.BUREO_CONFIG;
  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  const $ = (id) => document.getElementById(id);
  // web de pruebas (pruebas.limonplanes.com): su propia base de datos y sus propias funciones (config.js); no cuenta estadísticas
  const STAGING = /^pruebas\.|\.pages\.dev$|\.workers\.dev$/.test(location.hostname);
  window.LIMON_STAGING = STAGING;
  // errores de JavaScript: se cuentan de forma anónima (tipo y mensaje recortado, sin datos de quién) para verlos en el parte diario
  if (location.hostname === 'limonplanes.com') {
    let enviados = 0;
    const contar = (kind, msg) => {
      if (enviados >= 3 || !msg || /ResizeObserver|Script error|extension:\/\//i.test(msg)) return;
      enviados++;
      // si es un error nuevo (o ya van 10 hoy), la base de datos deja un aviso para los administradores y aquí se manda al momento
      try { sb.rpc('contar_error', { p_kind: kind, p_msg: String(msg).slice(0, 300) }).then(({ data }) => { if (data === true) window.limonFn('limon-mail', { body: { action: 'flush' } }).catch(() => { }); }, () => { }); } catch (e) { }
    };
    window.addEventListener('error', (ev) => contar('error', (ev.message || '') + (ev.filename ? ' @' + ev.filename.split('/').pop() + ':' + ev.lineno : '')));
    window.addEventListener('unhandledrejection', (ev) => contar('promesa', ev.reason && (ev.reason.message || String(ev.reason))));
  }
  window.limonFn = async function (name, opts) {
    return sb.functions.invoke(name, opts);
  };
  // enlace de «He olvidado mi contraseña»: se detecta antes de que la app termine de cargar
  let recovery = /type=recovery/.test(location.hash);
  sb.auth.onAuthStateChange((evt) => { if (evt === 'PASSWORD_RECOVERY') { recovery = true; if (window.__limonPw) window.__limonPw(); } });
  const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

  // archivos estáticos que publica la web cada vez que se cargan datos (engine/src/export_events.py)
  const hoyStr = () => ymd(new Date());
  async function estatico(nombre, maxHoras) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch('datos/' + encodeURIComponent(nombre) + '.json?d=' + hoyStr(), { signal: ctl.signal });
      clearTimeout(t);
      if (!r.ok) return null;
      const j = await r.json();
      if (maxHoras && (!j.generado || Date.now() - Date.parse(j.generado) > maxHoras * 3600e3)) return null;
      return j;
    } catch (e) { return null; }
  }
  // Supabase con tiempo máximo: si no responde (p. ej. bloqueos de IPs de Cloudflare los días de partido), la app sigue
  const aTiempo = (p, ms) => Promise.race([Promise.resolve(p), new Promise((ok) => setTimeout(() => ok({ data: null, error: { message: 'sin respuesta' } }), ms))]);

  async function loadTaxonomy() {
    const st = await estatico('taxonomia', 24 * 7);
    if (st) return st.grupos.filter((x) => x.id !== 'otros').map((x) => ({
      id: x.id, name: x.name,
      items: st.categorias.filter((k) => k.group_id === x.id).map((k) => ({ id: k.id, label: k.label }))
    }));
    const [g, c] = await Promise.all([
      sb.from('category_groups').select('id,name,position').order('position'),
      sb.from('categories').select('id,group_id,label,position').eq('is_generic', false).order('position')
    ]);
    if (g.error) throw g.error;
    if (c.error) throw c.error;
    return g.data.filter((x) => x.id !== 'otros').map((x) => ({
      id: x.id, name: x.name,
      items: c.data.filter((k) => k.group_id === x.id).map((k) => ({ id: k.id, label: k.label }))
    }));
  }

  // formato compacto de los archivos (export_events.py, formato 2) → la misma forma que devuelve Supabase
  function desdeCompacto(a) {
    if (a.formato !== 2) return a.eventos;
    const F = a.fuentes || [];
    return a.eventos.map((r) => {
      const fu = (r.fu || []).map((x) => ({ url: x[1] || null, sources: { name: F[x[0]] || 'Fuente' } }));
      return {
        id: r.i, city_id: r.m || a.zona, title: r.t, description: r.de || null, starts_on: r.s, ends_on: r.f || r.s,
        time_text: r.h || null, district: r.d || null, price_text: r.p || null, is_free: !!r.g, image_url: r.im || null,
        organizer_url: typeof r.w === 'number' ? (fu[r.w] || {}).url || null : r.w || null,
        is_unique: !!r.u, is_featured: !!r.x, ai_unique: false, topics: r.tp || [], series: r.se || null,
        lat: r.la ?? null, lng: r.lo ?? null, first_seen_at: r.a || null, venues: r.v ? { name: r.v, address: r.vd || null } : null,
        event_sessions: (r.ss || []).map((d) => ({ on_date: d })), event_categories: (r.c || []).map((c) => ({ category_id: c })),
        event_sources: fu
      };
    });
  }
  // la descarga de los planes de la zona empieza nada más abrir, a la vez que la de las ciudades
  const PEDIDOS = {};
  function pedirEventos(z) {
    if (!PEDIDOS[z]) PEDIDOS[z] = fetch('datos/eventos-' + encodeURIComponent(z) + '.json?d=' + ymd(new Date()), { cache: 'default' })
      .then((r) => { if (!r.ok) throw new Error('sin archivo ' + z); return r.json(); });
    return PEDIDOS[z];
  }

  async function loadEvents() {
    const today = ymd(new Date());
    const cols = 'id,city_id,title,description,starts_on,ends_on,time_text,district,price_text,is_free,image_url,organizer_url,' +
      'is_unique,is_featured,ai_unique,topics,series,lat,lng,first_seen_at,venues(name,address),event_sessions(on_date),event_categories(category_id),event_sources(url,sources(name))';
    // 1) planes del día en archivos estáticos (CDN, comprimidos y en caché): una descarga por zona, sin cargar Supabase
    //    + los planes que hayan entrado después de generarlos; 2) si algo falla, la consulta directa de siempre
    const zonas = C.scope || [C.city];
    try {
      const arch = await Promise.all(zonas.map(pedirEventos));
      const gen = arch.map((a) => a.generado).sort()[0];
      if (!gen || Date.now() - Date.parse(gen) > 40 * 3600e3) throw new Error('archivo viejo');
      if (window.limonSplash) window.limonSplash(0.7);
      const byId = new Map();
      for (const a of arch) for (const e of desdeCompacto(a)) if (e.ends_on >= today) byId.set(e.id, e);
      // lo que haya entrado después de generar los archivos: si Supabase tarda, se abre sin ello (sale en el siguiente archivo)
      const nuevos = await aTiempo(sb.from('events').select(cols).in('city_id', zonas).gte('ends_on', today).gt('first_seen_at', gen).limit(1000), 800);
      if (!nuevos.error && nuevos.data) for (const e of nuevos.data) byId.set(e.id, e);
      return mapEvents([...byId.values()].sort((a, b) => (a.starts_on < b.starts_on ? -1 : a.starts_on > b.starts_on ? 1 : a.id - b.id)));
    } catch (err) { console.warn('planes desde Supabase:', err.message || err); }
    const out = [];
    for (let from = 0; ; from += 1000) {
      // zona: una ciudad, una provincia entera (sus eventos + los de sus ciudades) o un municipio de la provincia
      let q = sb.from('events').select(cols).gte('ends_on', today);
      q = q.in('city_id', C.scope || [C.city]);  // con un municipio elegido también: sus alrededores salen detrás
      const r = await q.order('starts_on').order('id').range(from, from + 999);
      if (r.error) throw r.error;
      out.push(...r.data);
      if (window.limonSplash) window.limonSplash(Math.min(0.85, 0.3 + (from / 1000 + 1) * 0.12));
      if (r.data.length < 1000) break;
    }
    return mapEvents(out);
  }
  function mapEvents(out) {
    return out.map((e) => ({
      id: 'e' + e.id,
      titulo: e.title,
      descripcion: e.description || '',
      inicio: e.starts_on,
      fin: e.ends_on,
      hora: e.time_text,
      lugar: e.venues ? e.venues.name : null,
      direccion: e.venues ? e.venues.address || null : null,
      // en la provincia, el «distrito» es el municipio: los planes de Bilbao cuentan como «Bilbao»
      distrito: e.city_id !== C.city && C.names ? C.names[e.city_id] : e.district,
      lat: e.lat, lng: e.lng,
      precio: e.price_text,
      gratis: e.is_free,
      imagen: e.image_url,
      web_organizador: e.organizer_url,
      unico: e.is_unique || e.ai_unique,
      alta: e.first_seen_at,  // cuándo entró en Limón
      temas: e.topics || [],
      serie: e.series,
      destacado: e.is_featured,
      sesiones: (e.event_sessions || []).map((s) => s.on_date).sort(),
      cats: (e.event_categories || []).map((c) => c.category_id),
      fuentes: (e.event_sources || []).map((s) => ({ nombre: s.sources ? s.sources.name : 'Fuente', url: s.url }))
    })).map((e) => {
      // sesiones que no llegan al final del periodo (p. ej. un plan de dos meses con solo dos fechas sueltas, mal juntadas de otra
      // fuente): no son fiables y el plan se trata como periodo seguido, para que salga en cualquier día entre inicio y fin
      if (e.sesiones.length > 1 && e.fin && e.sesiones[e.sesiones.length - 1] < e.fin) e.sesiones = [];
      if (!e.sesiones.length) e.sesiones = [e.inicio];
      return e;
    });
  }

  async function loadClosures() {
    if (C.muni) return [];
    const zonas = C.scope || [C.city];
    const st = await Promise.all(zonas.map((z) => estatico('cortes-' + z, 30)));
    if (st.every(Boolean)) return st.flatMap((x) => x.cortes);
    const r = await aTiempo(sb.from('closures').select('title,kind,summary,streets,lines,stations,district,ranges,source_url,source_name,geom').in('city_id', C.scope || [C.city]), 6000);
    if (r.error) { console.warn('cortes', r.error); return []; }
    return r.data;
  }

  // avisos naranja y rojo de AEMET para la zona (se actualizan cada media hora en Supabase)
  window.limonAvisos = async function () {
    try {
      const r = await aTiempo(sb.from('weather_alerts').select('level,phenomenon,zone,starts,ends').in('city_id', C.scope || [C.city]).gte('ends', new Date().toISOString()).order('starts'), 5000);
      return r.error || !r.data ? [] : r.data;
    } catch (e) { return []; }
  };

  async function loadAudit() {
    const r = await aTiempo(sb.from('coverage_runs').select('run_at,group_id,found,missing,pct_missing').eq('city_id', C.city).order('run_at', { ascending: false }).limit(40), 5000);
    if (r.error || !r.data || !r.data.length) return null;
    const last = r.data[0].run_at;
    const c = await sb.from('source_candidates').select('domain,hits,example_url,example_title,status').eq('city_id', C.city).eq('status', 'nueva').order('hits', { ascending: false }).limit(12);
    return { runs: r.data.filter((x) => x.run_at === last), cands: c.data || [] };
  }

  async function loadSources() {
    const st = await Promise.all((C.scope || [C.city]).map((z) => estatico('fuentes-' + z, 24 * 7)));
    if (st.every(Boolean)) return st.flatMap((x) => x.fuentes);
    const r = await aTiempo(sb.from('sources').select('name,url,method,license,last_run_at').in('city_id', C.scope || [C.city]).eq('status', 'activa').order('id'), 6000);
    return r.error || !r.data ? [] : r.data;
  }

  const toDbId = (id) => Number(String(id).replace(/^e/, ''));
  // ---------- contadores anónimos (solo números por día y zona: de dónde llega la visita y qué hace; sin persona ni dispositivo)
  // los robots y navegadores automáticos (pruebas, buscadores, vistas previas de enlaces) no cuentan
  const esRobot = (() => { try { return navigator.webdriver === true || /headless|\bbot\b|bot\/|bot;|adsbot|crawl|spider|slurp|facebookexternalhit|meta-external|lighthouse|preview/i.test(navigator.userAgent || ''); } catch (e) { return false; } })();
  // las vistas previas de enlaces de Meta abren la página con un navegador normal y se van: la visita solo cuenta cuando alguien toca, desliza o teclea
  function alInteractuar(fn) {
    const tipos = ['pointerdown', 'touchstart', 'keydown', 'wheel'];
    let hecho = false;
    const ya = () => { if (hecho) return; hecho = true; tipos.forEach((t) => removeEventListener(t, ya, true)); fn(); };
    tipos.forEach((t) => addEventListener(t, ya, { capture: true, passive: true }));
  }
  window.limonContar = function (que) {
    if (location.hostname !== 'limonplanes.com' || !sb || esRobot) return;
    aTiempo(sb.rpc('contar', { p_city: C.city, p_que: que }), 4000).catch(() => { });
  };
  // de dónde llega la visita, una vez por sesión: ?o= de nuestros enlaces (ig, x, wa, tg, fb, c = compartido) o la web anterior
  function origenVisita() {
    try { if (sessionStorage.getItem('limon.origen')) return null; sessionStorage.setItem('limon.origen', '1'); } catch (e) { }
    const sp = new URLSearchParams(location.search), q = sp.get('o');
    if (q) { sp.delete('o'); try { history.replaceState(history.state, '', location.pathname + (sp.toString() ? '?' + sp : '') + location.hash); } catch (e) { } }
    const M = { ig: 'instagram', x: 'x', wa: 'whatsapp', tg: 'telegram', fb: 'facebook', c: 'compartido' };
    if (M[q]) return M[q];
    let h = '', ruta = '';
    try { const u = new URL(document.referrer); h = u.hostname.replace(/^www\./, ''); ruta = u.pathname; } catch (e) { }
    if (!h) return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone ? 'app' : 'directo';
    if (h === location.hostname) return /^\/(planes|evento|lugar)\//.test(ruta) ? 'paginas' : null;
    if (/(^|\.)google\./.test(h)) return 'google';
    if (/(^|\.)(bing\.com|duckduckgo\.com|ecosia\.org|yahoo\.com|qwant\.com)$/.test(h)) return 'bing';
    if (/(^|\.)instagram\.com$/.test(h)) return 'instagram';
    if (/^(t\.co|x\.com|twitter\.com|mobile\.twitter\.com)$/.test(h)) return 'x';
    if (/(^|\.)(facebook\.com|fb\.me)$/.test(h)) return 'facebook';
    if (/whatsapp/.test(h)) return 'whatsapp';
    if (/(^|\.)(t\.me|telegram\.org)$/.test(h)) return 'telegram';
    return 'otra_web';
  }
  // ---------- estadísticas de uso: solo con permiso (bureo.analytics = '1'), sin datos de contacto
  const TQ = []; let tTimer = null;
  const consent = () => { try { return localStorage.getItem('bureo.analytics'); } catch (e) { return null; } };
  function anonId() {
    // identificador aleatorio de este navegador, distinto del de «Quedar»: no se puede cruzar con nada más
    try { let d = localStorage.getItem('bureo.anon'); if (!d) { d = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).slice(0, 36); localStorage.setItem('bureo.anon', d); } return d; } catch (e) { return 'sin-almacen'; }
  }
  async function flushTrack() {
    if (!TQ.length || !sb) return;
    const rows = TQ.splice(0, 100).map((r) => (user ? Object.assign(r, { user_id: user.id }) : Object.assign(r, { device: anonId() })));
    const { error } = await sb.from('activity').insert(rows);
    if (error) console.warn('estadísticas', error.message);
  }
  window.limonTrack = function (kind, eventId, ctx) {
    if (consent() !== '1' || !sb || STAGING) return;
    const id = eventId ? toDbId(eventId) : null;
    TQ.push({ kind, event_id: id || null, city_id: C.city, ctx: ctx || null });
    clearTimeout(tTimer); tTimer = setTimeout(flushTrack, TQ.length >= 20 ? 0 : 4000);
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushTrack(); });
  window.limonConsent = {
    get: consent,
    async set(on) {
      try { localStorage.setItem('bureo.analytics', on ? '1' : '0'); } catch (e) { }
      if (!on) TQ.length = 0;
      if (user) await sb.from('profiles').update({ analytics: !!on }).eq('id', user.id);
    }
  };

  // ---------- cuenta
  let app = null, user = null, timers = {};

  // Sincronización con la cuenta, por diferencias. Para cada lista se recuerda lo que hay en la cuenta según la última
  // lectura o escritura (BASE). Al subir solo se borra lo que este dispositivo quitó de esa lista, nunca «todo lo que no esté
  // aquí»: un dispositivo con datos viejos o una lectura fallida no se lleva por delante lo de la cuenta.
  const BASE = {};  // prefs | saved | dismissed | went | nofui → Set de ids de la base de datos
  let pulling = false, lastPull = 0;
  // La BASE y los envíos pendientes se guardan en el dispositivo: un cambio hecho sin conexión (o cuyo envío falló)
  // se reintenta al volver la red o al abrir la app, y la siguiente lectura no lo pisa.
  const LS = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem('bureo.' + k) || 'null'); localStorage.setItem('bureo.' + k, JSON.stringify(v)); } catch (e) { return null; } };
  function guardaBase() { if (user) LS('syncbase', { uid: user.id, k: Object.fromEntries(Object.entries(BASE).map(([k, v]) => [k, [...v]])) }); }
  function cargaBase() {
    const b = LS('syncbase');
    if (b && user && b.uid === user.id) Object.entries(b.k || {}).forEach(([k, v]) => { if (!BASE[k]) BASE[k] = new Set(v); });
  }
  const pend = () => { const p = LS('pend'); return p && user && p.uid === user.id ? p.k : []; };
  function marcaPend(k, on) {
    if (!user) return;
    const ks = new Set(pend()); if (on) ks.add(k); else ks.delete(k);
    LS('pend', { uid: user.id, k: [...ks] });
  }
  async function empuja(k, v) {
    try { await pushKey(k, v); marcaPend(k, false); guardaBase(); }
    catch (e) { marcaPend(k, true); console.warn('sync', k, e); }
  }
  async function reintenta() {
    if (!user || !app) return;
    const local = app.get();
    for (const k of pend()) if (k in local) await empuja(k, local[k]);
  }
  window.addEventListener('online', () => { reintenta(); });
  async function pushKey(k, v) {
    if (!user) return;
    const uid = user.id;
    const chk = (r) => { if (r && r.error) throw r.error; return r; };
    if (k === 'prefs') {
      const ids = Object.keys(v || {});
      const gone = BASE.prefs ? [...BASE.prefs].filter((id) => !ids.includes(id)) : [];
      if (gone.length) chk(await sb.from('user_interests').delete().eq('user_id', uid).in('category_id', gone));
      if (ids.length) chk(await sb.from('user_interests').upsert(ids.map((c) => ({ user_id: uid, category_id: c, value: v[c], updated_at: new Date().toISOString() }))));
      BASE.prefs = new Set(ids);
    } else if (k === 'saved' || k === 'dismissed' || k === 'went' || k === 'nofui') {
      // attendance guarda «fui» (went = true) y «no pude ir» (went = false, la respuesta a «¿Al final fuiste?»)
      const table = k === 'saved' ? 'saved_events' : k === 'dismissed' ? 'dismissed_events' : 'attendance';
      const ids = (v || []).map(toDbId).filter(Boolean);
      const gone = BASE[k] ? [...BASE[k]].filter((id) => !ids.includes(id)) : [];
      if (gone.length) {
        let del = sb.from(table).delete().eq('user_id', uid).in('event_id', gone);
        if (table === 'attendance') del = del.eq('went', k === 'went');
        chk(await del);
      }
      if (ids.length) {
        if (k === 'went') chk(await sb.from(table).upsert(ids.map((id) => ({ user_id: uid, event_id: id, went: true })), { onConflict: 'user_id,event_id' }));
        else if (k === 'nofui') chk(await sb.from(table).upsert(ids.map((id) => ({ user_id: uid, event_id: id, went: false })), { onConflict: 'user_id,event_id', ignoreDuplicates: true }));
        else chk(await sb.from(table).upsert(ids.map((id) => ({ user_id: uid, event_id: id })), { ignoreDuplicates: true }));
      }
      BASE[k] = new Set(ids);
    } else if (k === 'dias') {
      // el día elegido de cada plan guardado (saved_events.day); null = aún no lo sabe
      const rows = (app.get().saved || []).map((id) => ({ user_id: uid, event_id: toDbId(id), day: (v || {})[id] || null })).filter((r) => r.event_id);
      if (rows.length) chk(await sb.from('saved_events').upsert(rows, { onConflict: 'user_id,event_id' }));
    } else if (k === 'taste') {
      chk(await sb.from('profiles').update({ taste: v }).eq('id', uid));
    } else if (k === 'learned') {
      chk(await sb.from('profiles').update({ learned: v }).eq('id', uid));
    } else if (k === 'streets') {
      chk(await sb.from('profiles').update({ my_streets: v }).eq('id', uid));
    } else if (k === 'opts') {
      chk(await sb.from('profiles').update({ with_kids: !!v.ninos, with_dog: !!v.perro }).eq('id', uid));
    }
  }
  function sync(k, v) {
    if (pulling || !user || !['prefs', 'saved', 'dias', 'opts', 'streets', 'dismissed', 'went', 'nofui', 'learned', 'taste'].includes(k)) return;
    clearTimeout(timers[k]);
    marcaPend(k, true);
    timers[k] = setTimeout(() => empuja(k, v), 400);
  }

  async function pullAccount() {
    const uid = user.id;
    lastPull = Date.now();
    const [i, s, p, d, w] = await Promise.all([
      sb.from('user_interests').select('category_id,value').eq('user_id', uid),
      sb.from('saved_events').select('event_id,day').eq('user_id', uid),
      sb.from('profiles').select('with_kids,with_dog,my_streets,learned,taste,taste_text,city_id,analytics').eq('id', uid).maybeSingle(),
      sb.from('dismissed_events').select('event_id').eq('user_id', uid),
      sb.from('attendance').select('event_id,went').eq('user_id', uid)
    ]);
    if (!user || user.id !== uid) return;
    // el permiso de estadísticas va con la cuenta; si se dio antes de entrar, se guarda en ella
    const pa = p.data ? p.data.analytics : null;
    if (pa === true || pa === false) { try { localStorage.setItem('bureo.analytics', pa ? '1' : '0'); } catch (e) { } }
    else if (!p.error && (consent() === '1' || consent() === '0')) sb.from('profiles').update({ analytics: consent() === '1' }).eq('id', uid);
    // en un navegador nuevo, se abre la ciudad que la persona tiene en su cuenta
    const pc = p.data && p.data.city_id;
    let chosen = null; try { chosen = localStorage.getItem('bureo.city'); } catch (e) { }
    if (pc && !chosen && !new URLSearchParams(location.search).get('c') && pc !== C.city && CITIES.some((c) => c.id === pc && c.status === 'publicada')) { window.limonCity.set(pc); return; }
    if (!p.error && (!pc || (chosen && chosen !== pc))) sb.from('profiles').update({ city_id: C.city }).eq('id', uid);

    // Fusión: lo de la cuenta + lo que este dispositivo añadió y aún no estaba en ella. Lo que la cuenta ya no tiene pero
    // este dispositivo sí conocía (otro dispositivo lo quitó) se va. Una lectura con error no toca esa clave.
    cargaBase();
    const local = app.get(), out = {}, subir = [], pendientes = pend();
    const lista = (k, rows) => {
      const base = BASE[k], mias = (local[k] || []).map(toDbId);
      // lo que este dispositivo quitó y aún no llegó a la cuenta (envío pendiente) no vuelve a aparecer
      const quitados = base && pendientes.includes(k) ? new Set([...base].filter((id) => !mias.includes(id))) : new Set();
      const remoto = rows.filter((r) => !quitados.has(r.event_id)).map((r) => 'e' + r.event_id);
      const nuevos = (local[k] || []).filter((id) => !(base && base.has(toDbId(id))) && !remoto.includes(id));
      BASE[k] = new Set(rows.map((r) => r.event_id));
      out[k] = remoto.concat(nuevos);
      if (nuevos.length || quitados.size) subir.push(k);
    };
    if (!s.error) {
      lista('saved', s.data || []);
      // día elegido: el de la cuenta; si la cuenta no tiene y este dispositivo sí, se sube
      const dd = {}, ld = local.dias || {};
      (s.data || []).forEach((r) => { if (r.day) dd['e' + r.event_id] = r.day; });
      let falta = false;
      (out.saved || []).forEach((id) => { if (!dd[id] && ld[id]) { dd[id] = ld[id]; falta = true; } });
      out.dias = dd;
      if (falta) subir.push('dias');
    }
    if (!d.error) lista('dismissed', d.data || []);
    if (!w.error) { lista('went', (w.data || []).filter((r) => r.went)); lista('nofui', (w.data || []).filter((r) => !r.went)); }
    if (!i.error) {
      const base = BASE.prefs, extra = {}, lp = local.prefs || {};
      const quitadas = base && pendientes.includes('prefs') ? [...base].filter((c) => !(c in lp)) : [];
      const remoto = Object.fromEntries((i.data || []).filter((r) => !quitadas.includes(r.category_id)).map((r) => [r.category_id, r.value]));
      Object.keys(local.prefs || {}).forEach((c) => { if (!(c in remoto) && !(base && base.has(c))) extra[c] = local.prefs[c]; });
      BASE.prefs = new Set((i.data || []).map((r) => r.category_id));
      out.prefs = Object.assign({}, remoto, extra, pendientes.includes('prefs') ? lp : {});
      if (Object.keys(extra).length || quitadas.length) subir.push('prefs');
    }
    if (!p.error && p.data) {
      const st = p.data.my_streets || [], ls = local.streets || [];
      out.streets = st.length ? st : ls;
      if (!st.length && ls.length) subir.push('streets');
      const le = p.data.learned || {};
      out.learned = Object.keys(le).length ? le : (local.learned || {});
      if (!Object.keys(le).length && Object.keys(local.learned || {}).length) subir.push('learned');
      const ro = { ninos: !!p.data.with_kids, perro: !!p.data.with_dog };
      out.opts = (ro.ninos || ro.perro || !(local.opts && (local.opts.ninos || local.opts.perro))) ? ro : local.opts;
      if (out.opts !== ro) subir.push('opts');
    }
    pulling = true;
    try { app.set(out); } finally { pulling = false; }
    guardaBase();
    for (const k of subir) await empuja(k, out[k]);
    await reintenta();
    if (!p.error && p.data && (p.data.taste || p.data.taste_text)) app.set({ taste: p.data.taste, taste_text: p.data.taste_text });
  }

  function renderAccount() {
    $('acc-out').hidden = !!user;
    $('acc-in').hidden = !user;
    if (user) $('acc-who').textContent = user.email || 'tu cuenta';
  }

  function wireAccount() {
    const back = location.origin + location.pathname;
    const ES = (m) => {
      m = String(m || '');
      if (/invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos. Si nunca pusiste contraseña, entra con un enlace o pulsa «He olvidado mi contraseña».';
      if (/email not confirmed/i.test(m)) return 'Aún no has confirmado tu correo: abre el enlace que te enviamos al crear la cuenta.';
      if (/already registered|already exists/i.test(m)) return 'Ya hay una cuenta con ese correo: entra o recupera la contraseña.';
      if (/password should be|at least|weak/i.test(m)) return 'La contraseña es demasiado débil: usa al menos 8 caracteres y mezcla letras y números.';
      if (/rate limit|too many|seconds/i.test(m)) return 'Demasiados intentos seguidos. Espera un minuto y vuelve a probar.';
      if (/same.*password|different from the old/i.test(m)) return 'Esa ya es tu contraseña actual.';
      if (/captcha/i.test(m)) return 'No hemos podido comprobar que no eres un robot. Recarga la página y vuelve a probar.';
      if (/pwned|leaked|compromised/i.test(m)) return 'Esa contraseña aparece en filtraciones conocidas de internet: elige otra.';
      return m;
    };
    // captcha invisible (Cloudflare Turnstile) contra registros y accesos automáticos: se carga solo al tocar el formulario
    const TS_KEY = (window.BUREO_CONFIG || {}).turnstile;
    let tsToken = null, tsWait = null, tsId = null;
    const tsLoad = () => {
      if (!TS_KEY || tsWait) return tsWait;
      tsWait = new Promise((ok) => {
        window.__limonTs = () => {
          tsId = window.turnstile.render('#acc-captcha', { sitekey: TS_KEY, size: 'flexible', appearance: 'interaction-only', language: 'es',
            callback: (t) => { tsToken = t; ok(); }, 'expired-callback': () => { tsToken = null; }, 'error-callback': () => { tsToken = null; ok(); } });
        };
        const s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__limonTs'; s.async = true;
        s.onerror = () => ok(); document.head.appendChild(s);
      });
      return tsWait;
    };
    const tsTake = async () => {
      if (!TS_KEY) return undefined;
      tsLoad();
      for (let i = 0; !tsToken && i < 50; i++) await new Promise((r) => setTimeout(r, 200));
      const t = tsToken; tsToken = null;
      try { if (tsId !== null) window.turnstile.reset(tsId); } catch (e) { }
      return t || undefined;
    };
    $('acc-form').addEventListener('focusin', tsLoad);
    $('acc-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const mode = (ev.submitter && ev.submitter.dataset.mode) || 'login';
      const email = $('acc-email').value.trim(), password = $('acc-pass').value;
      const msg = (t) => { $('acc-msg').textContent = t; };
      if (!email) { msg('Escribe tu correo.'); return; }
      if ((mode === 'login' || mode === 'signup') && password.length < 8) { msg(mode === 'signup' ? 'Elige una contraseña de al menos 8 caracteres.' : 'Escribe tu contraseña (o pide un enlace para entrar sin ella).'); $('acc-pass').focus(); return; }
      msg(mode === 'login' ? 'Entrando…' : 'Enviando…');
      const captchaToken = await tsTake();
      if (TS_KEY && !captchaToken) { msg('No hemos podido comprobar que no eres un robot. Recarga la página y vuelve a probar.'); return; }
      let r;
      if (mode === 'login') r = await sb.auth.signInWithPassword({ email, password, options: { captchaToken } });
      else if (mode === 'signup') r = await sb.auth.signUp({ email, password, options: { emailRedirectTo: back, captchaToken } });
      else if (mode === 'reset') r = await sb.auth.resetPasswordForEmail(email, { redirectTo: back, captchaToken });
      else r = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: back, captchaToken } });
      if (r.error) { msg(ES(r.error.message)); return; }
      if (mode === 'signup') { window.limonFn('limon-mail', { body: { action: 'flush' } }).catch(() => { }); window.limonContar('registro'); }  // aviso al admin de un registro nuevo
      $('acc-pass').value = '';
      if (mode === 'login') msg('');
      else if (mode === 'signup') {
        // si el correo ya tiene cuenta, Supabase no envía nada y devuelve un usuario sin identidades
        const dup = r.data && r.data.user && Array.isArray(r.data.user.identities) && r.data.user.identities.length === 0;
        msg(r.data && r.data.session ? '' : dup ? 'Ya tienes una cuenta con ' + email + '. Pulsa «He olvidado mi contraseña» para ponerle una, o pide un enlace para entrar sin ella.'
          : 'Te hemos enviado un correo a ' + email + ' para confirmar la cuenta. Ábrelo y ya estarás dentro.');
      }
      else if (mode === 'reset') msg('Si hay una cuenta con ' + email + ', te llegará un enlace para poner una contraseña nueva.');
      else msg('Te hemos enviado un enlace a ' + email + '. Ábrelo en este dispositivo para entrar.');
    });
    if ((window.BUREO_CONFIG || {}).google) {
      $('acc-google').hidden = false;
      $('acc-google').addEventListener('click', async () => {
        const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back } });
        if (error) $('acc-msg').textContent = 'No se ha podido abrir Google: ' + ES(error.message);
      });
    }
    // ventana directa para poner la contraseña nueva al volver del correo
    window.__limonPw = () => {
      const d = $('pw-dlg');
      if (d && !d.open) { if (d.showModal) d.showModal(); else d.setAttribute('open', ''); setTimeout(() => $('pw-dlg-1').focus(), 50); }
    };
    if (recovery) window.__limonPw();
    $('pw-dlg-show').addEventListener('change', (ev) => { ['pw-dlg-1', 'pw-dlg-2'].forEach((id) => { $(id).type = ev.target.checked ? 'text' : 'password'; }); });
    $('pw-dlg-later').addEventListener('click', () => $('pw-dlg').close());
    $('pw-dlg-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const a = $('pw-dlg-1').value, b = $('pw-dlg-2').value, m = $('pw-dlg-msg');
      if (a.length < 8) { m.textContent = 'Mínimo 8 caracteres.'; return; }
      if (a !== b) { m.textContent = 'Las dos contraseñas no coinciden.'; $('pw-dlg-2').focus(); return; }
      $('pw-dlg-ok').disabled = true; m.textContent = 'Guardando…';
      const { error } = await sb.auth.updateUser({ password: a });
      $('pw-dlg-ok').disabled = false;
      if (error) { m.textContent = ES(error.message); return; }
      m.textContent = '¡Listo! Ya puedes entrar con tu correo y esta contraseña.';
      $('pw-dlg-1').value = $('pw-dlg-2').value = '';
      setTimeout(() => $('pw-dlg').close(), 1600);
    });
    $('acc-pw-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const password = $('acc-pw-new').value;
      if (password.length < 8) { $('acc-pw-msg').textContent = 'Mínimo 8 caracteres.'; return; }
      $('acc-pw-msg').textContent = 'Guardando…';
      const { error } = await sb.auth.updateUser({ password });
      $('acc-pw-msg').textContent = error ? ES(error.message) : 'Contraseña guardada. Ya puedes entrar con ella en cualquier dispositivo.';
      if (!error) $('acc-pw-new').value = '';
    });
    $('acc-logout').addEventListener('click', async () => { await sb.auth.signOut(); });
    $('acc-export').addEventListener('click', async () => {
      if (!user) return;
      const uid = user.id, q = (t, col) => sb.from(t).select('*').eq(col || 'user_id', uid);
      const [p, i, sv, at, di, se, inv, rs] = await Promise.all([q('profiles', 'id'), q('user_interests'), q('saved_events'), q('attendance'), q('dismissed_events'), q('submitted_events', 'owner'),
        sb.from('plan_invites').select('*, plan_rsvps(name,status,created_at)').eq('owner', uid), q('plan_rsvps')]);
      const [fw, tf, ls, lf] = await Promise.all([sb.from('follows').select('*'), q('topic_follows'), sb.from('user_lists').select('*, list_items(event_id,note,added_at)').eq('owner', uid), q('list_follows')]);
      const [idd, idv, act] = await Promise.all([q('ideas', 'author'), q('idea_votes'), q('activity').order('created_at', { ascending: false }).limit(5000)]);
      const out = { exportado: new Date().toISOString(), email: user.email, perfil: p.data, intereses: i.data, guardados: sv.data,
        asistencias: at.data, descartados: di.data, eventos_publicados: se.data, planes_propuestos: inv.data, mis_respuestas_a_planes: rs.data,
        seguidores_y_seguidos: fw.data, lo_que_sigues: tf.data, mis_listas: ls.data, listas_que_sigo: lf.data, mis_ideas: idd.data, mis_votos: idv.data, estadisticas_de_uso: act.data };
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
      a.download = 'limon-mis-datos.json'; document.body.appendChild(a); a.click(); a.remove();
    });
    $('acc-del-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if ($('acc-del').value.trim() !== 'BORRAR') { $('acc-del-msg').textContent = 'Escribe BORRAR en mayúsculas para confirmar.'; return; }
      $('acc-del-msg').textContent = 'Borrando…';
      const res = await window.limonDB.fn('limon-account', { action: 'delete', confirm: 'BORRAR' });
      if (!res || res.error) { $('acc-del-msg').textContent = (res && res.error) || 'No se ha podido borrar.'; return; }
      try { Object.keys(localStorage).filter((k) => k.startsWith('bureo.')).forEach((k) => localStorage.removeItem(k)); } catch (e) { }
      await sb.auth.signOut();
      alert('Tu cuenta y tus datos se han borrado.');
      location.reload();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && user && Date.now() - lastPull > 60e3) pullAccount().catch((e) => console.warn('pull', e));
    });
    sb.auth.onAuthStateChange((evt, session) => {
      const was = user && user.id;
      if (evt === 'SIGNED_OUT' && was) {
        // lo de la cuenta no se queda en este navegador para la siguiente persona (sigue en la cuenta)
        try { ['prefs', 'saved', 'dias', 'dismissed', 'went', 'nofui', 'learned', 'streets', 'taste', 'taste_text', 'opts', 'syncbase', 'pend'].forEach((k) => localStorage.removeItem('bureo.' + k)); } catch (e) { }
        Object.keys(BASE).forEach((k) => delete BASE[k]);
        try { caches.keys().then((ks) => ks.filter((n) => /sb|supabase|limon-api/i.test(n)).forEach((n) => caches.delete(n))); } catch (e) { }
        setTimeout(() => location.reload(), 50);
      }
      user = session ? session.user : null;
      renderAccount();

      if (app && app.setUser) app.setUser(!!user);
      if (user && user.id !== was) pullAccount().catch((e) => console.warn('pull', e));
      // cuenta recién creada (con Google o con enlace): que el aviso al admin salga ya
      if (user && user.id !== was && Date.now() - new Date(user.created_at).getTime() < 10 * 60e3) window.limonFn('limon-mail', { body: { action: 'flush' } }).catch(() => { });
    });
  }

  // acceso directo para las secciones de cuenta (organizadores, admin, calendario)
  window.limonDB = { sb, user: () => user, fn: async (name, body) => {
    if (!user) return { error: 'Entra con tu cuenta.' };
    const { data, error } = await window.limonFn(name, { body });
    if (error) { try { const b = await error.context.json(); return { error: b.error || 'Error del servidor' }; } catch (e) { return { error: 'No se ha podido contactar con el servidor.' }; } }
    return data;
  } };

  // IA en el servidor (función limon-ai): solo con sesión
  window.limonAI = async function (payload) {
    if (!user) return { error: 'Entra con tu cuenta para usar esta función.' };
    const { data, error } = await window.limonFn('limon-ai', { body: Object.assign({ city: C.city }, payload) });
    if (error) {
      try { const b = await error.context.json(); return { error: b.error || 'No se ha podido conectar. Prueba en un rato.' }; }
      catch (e) { return { error: 'No se ha podido conectar. Prueba en un rato.' }; }
    }
    return data;
  };

  // ciudades: la elegida en este navegador, la de ?c= (vista previa, también de ciudades en borrador) o Madrid
  let CITIES = [], CITY = null;
  // ---------- zona según dónde estás: se calcula en el propio navegador con las zonas de Limón; la posición no se envía a nadie
  const kmTo = (a, b, c, d) => { const r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return Math.sqrt(x * x + y * y) * 6371; };
  async function zoneAt(lat, lng) {
    const pub = CITIES.filter((c) => c.status === 'publicada');
    const inBox = (c) => Array.isArray(c.bbox) && lng >= c.bbox[0] && lat >= c.bbox[1] && lng <= c.bbox[2] && lat <= c.bbox[3];
    const byDist = (a, b) => kmTo(lat, lng, a.lat, a.lng) - kmTo(lat, lng, b.lat, b.lng);
    const city = pub.filter((c) => c.kind !== 'provincia' && inBox(c)).sort(byDist)[0];
    if (city) return city.id;
    const prov = pub.find((c) => c.kind === 'provincia' && inBox(c));
    if (prov) {
      // municipio: el de los planes con ubicación más cercanos (a menos de 3 km); si no, toda la provincia.
      // Se descargan las ubicaciones de toda la provincia y se compara aquí, para no mandar tu posición al servidor.
      const r = await sb.from('events').select('district,lat,lng').eq('city_id', prov.id).not('district', 'is', null).not('lat', 'is', null).limit(5000);
      const best = (r.data || []).map((e) => [e.district, kmTo(lat, lng, e.lat, e.lng)]).sort((a, b) => a[1] - b[1])[0];
      return best && best[1] < 3 && (prov.districts || []).includes(best[0]) ? prov.id + '|' + best[0] : prov.id;
    }
    // cerca de una ciudad sin provincia entera (p. ej. el área de Madrid)
    const near = pub.filter((c) => c.kind !== 'provincia' && !pub.some((p) => p.id === c.parent) && kmTo(lat, lng, c.lat, c.lng) < 30).sort(byDist)[0];
    return near ? near.id : null;
  }
  const getPos = (timeout) => new Promise((ok, ko) => navigator.geolocation
    ? navigator.geolocation.getCurrentPosition((p) => ok([p.coords.latitude, p.coords.longitude]), ko, { timeout, maximumAge: 30 * 60e3 })
    : ko(new Error('sin geolocalización')));
  async function geoGranted() {
    try { return navigator.permissions && (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch (e) { return false; }
  }

  async function loadCities() {
    const st = await estatico('ciudades', 24 * 7);
    const r = st ? { data: st.ciudades } : await aTiempo(sb.from('cities').select('id,name,region,lat,lng,bbox,districts,stadiums,features,status,position,kind,parent,munis').order('position'), 8000);
    CITIES = r.data || [];
    const qp = new URLSearchParams(location.search);
    let saved = null; try { saved = localStorage.getItem('bureo.city'); } catch (e) { }
    // vuelta atrás tras cambiar de zona (?volver=): se recupera la zona de entonces y se quita del enlace
    const qv = qp.get('volver');
    if (qv && /^[a-z0-9_-]{2,30}(\|[^|]{1,80})?$/i.test(qv)) {
      if (qv !== saved) { try { localStorage.setItem('bureo.city', qv); if (saved) localStorage.setItem('bureo.city.prev', saved); } catch (e) { } saved = qv; }
      try { qp.delete('volver'); history.replaceState(history.state, '', location.pathname + (qp.toString() ? '?' + qp : '')); } catch (e) { }
    }
    const [sid, smuni] = (saved || '').split('|');
    const pick = (id) => CITIES.find((c) => c.id === id);
    let base = null, muni = null;
    const qc = (qp.get('c') || '').toLowerCase();
    if (qc && pick(qc)) { base = pick(qc); muni = qp.get('m'); }
    else if (sid && pick(sid) && pick(sid).status === 'publicada') { base = pick(sid); muni = smuni || null; }
    else if (await geoGranted()) {
      // primera visita con permiso de ubicación ya concedido: se abre directamente la zona donde estás
      try {
        const [la, lo] = await getPos(4000), z = await zoneAt(la, lo);
        if (z) { const [zb, zm] = z.split('|'); base = pick(zb); muni = zm || null; window.__limonAutoZone = true; try { localStorage.setItem('bureo.city', z); } catch (e) { } }
        else window.__limonNoZone = true;
      } catch (e) { }
    }
    base = base || pick(C.city) || CITIES[0] || { id: C.city, name: 'Madrid', lat: 40.4168, lng: -3.7038, districts: [], stadiums: [], features: { calle: true } };
    const kids = CITIES.filter((c) => c.parent === base.id);
    if (base.kind !== 'provincia' || !((base.districts || []).includes(muni) || (base.munis || {})[muni]) || kids.some((k) => k.name === muni)) muni = null;
    C.city = base.id; C.muni = muni; C.scope = [base.id].concat(kids.map((k) => k.id));
    C.names = Object.fromEntries(kids.map((k) => [k.id, k.name]));
    if (muni) {
      // un municipio: se cargan los planes de toda la provincia y la app enseña los del pueblo y, después, los de alrededor por distancia
      const ll = (base.munis || {})[muni];
      CITY = Object.assign({}, base, { name: muni, muni, province: base.name, districts: [], features: { instagram: (base.features || {}).instagram, x: (base.features || {}).x }, stadiums: [] }, ll ? { lat: ll[0], lng: ll[1], muniCenter: true } : {});
    }
    else if (base.kind === 'provincia') CITY = Object.assign({}, base, { districts: [...new Set((base.districts || []).concat(kids.map((k) => k.name)))].sort((a, b) => a.localeCompare(b, 'es')) });
    else CITY = base;
  }
  // centro de un municipio sin fila propia: la media de sus planes situados
  function centerOn(evs) {
    const pts = evs.filter((e) => e.lat && e.lng && e.distrito === CITY.muni);
    if (!CITY.muni || CITY.muniCenter || !pts.length) return;
    CITY.lat = pts.reduce((a, e) => a + e.lat, 0) / pts.length; CITY.lng = pts.reduce((a, e) => a + e.lng, 0) / pts.length;
  }
  // texto leído de la ficha original de un evento sin descripción (columna details, se rellena cada noche)
  window.limonDetails = async (id) => {
    try { const r = await sb.from('events').select('details').eq('id', +String(id).replace(/^e/, '')).maybeSingle(); return (r.data && r.data.details) || ''; } catch (e) { return ''; }
  };
  window.limonCity = {
    list: () => CITIES, current: () => CITY,
    // id = «madrid», «bizkaia» (toda la provincia) o «bizkaia|Getxo» (un municipio de la provincia)
    async set(id) {
      const [base, muni] = String(id).split('|'), c = CITIES.find((x) => x.id === base);
      // una zona en borrador solo se ve en vista previa (?c=), sin guardarla como propia
      if (c && c.status !== 'publicada') { location.href = location.pathname + '?c=' + encodeURIComponent(base) + (muni ? '&m=' + encodeURIComponent(muni) : ''); return; }
      // antes de cambiar, comprobar que los planes de la nueva zona se pueden descargar (sin conexión, se queda en la actual)
      try { await Promise.race([pedirEventos(base), new Promise((_, no) => setTimeout(() => no(new Error('tiempo')), 10000))]); }
      catch (e) {
        delete PEDIDOS[base];
        // sin archivo (p. ej. en pruebas, que no los genera) la app lee de la base de datos: se cambia igual; sin red, no
        if (!/^sin archivo/.test(e && e.message || '') || navigator.onLine === false) throw new Error('sin conexión');
      }
      const prev = window.limonCity.zone();
      try {
        if (prev && prev !== id) { localStorage.setItem('bureo.city.prev', prev); localStorage.setItem('bureo.city.just', prev); }
        localStorage.setItem('bureo.city', id);
        // zonas vistas hace poco (para ponerlas arriba en el selector)
        const rec = JSON.parse(localStorage.getItem('bureo.city.recent') || '[]').filter((z) => z !== id && z !== prev);
        localStorage.setItem('bureo.city.recent', JSON.stringify([id, prev].filter(Boolean).concat(rec).slice(0, 4)));
      } catch (e) { }
      if (user) await sb.from('profiles').update({ city_id: base }).eq('id', user.id);
      // el «atrás» del móvil o del navegador vuelve a la zona anterior: la entrada actual del historial lo recuerda
      try { if (prev && prev !== id) history.replaceState(history.state, '', location.pathname + '?volver=' + encodeURIComponent(prev)); } catch (e) { }
      location.href = location.pathname;
    },
    zone: () => (C.muni ? C.city + '|' + C.muni : C.city),
    // pide la ubicación y devuelve la zona de Limón donde estás (null si aún no cubrimos esa zona)
    async locate() { const [la, lo] = await getPos(10000); return zoneAt(la, lo); },
    chosen: () => { try { return !!localStorage.getItem('bureo.city') || new URLSearchParams(location.search).has('c'); } catch (e) { return true; } }
  };

  // al volver atrás, el navegador puede restaurar la página tal cual estaba (con la zona de entonces en pantalla):
  // la zona guardada pasa a ser la que se ve, para que al recargar no cambie
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted || !CITY) return;
    try {
      const z = window.limonCity.zone(), cur = localStorage.getItem('bureo.city');
      if (cur && cur !== z) { localStorage.setItem('bureo.city.prev', cur); localStorage.setItem('bureo.city', z); localStorage.removeItem('bureo.city.just'); }
      if (/[?&]volver=/.test(location.search)) history.replaceState(history.state, '', location.pathname);
    } catch (e) { }
  });

  window.bootLimon = async function (startApp) {
    $('pt-h').textContent = 'Cargando planes…';
    try {
      const sp = window.limonSplash || (() => { });
      sp(0.15);
      // adelanta la descarga más grande con la zona que probablemente toque (la del enlace o la última elegida)
      let zg = new URLSearchParams(location.search).get('c'); try { zg = zg || (localStorage.getItem('bureo.city') || '').split('|')[0]; } catch (e) { }
      if (/^[a-z0-9_-]{2,30}$/.test(zg || C.city)) pedirEventos(zg || C.city).catch(() => { });
      await loadCities();
      sp(0.3);
      // contador anónimo de aperturas por ciudad y día: el servidor cuenta cada conexión una sola vez al día (sin guardar la IP)
      // y el origen de la visita; los dos solo cuando hay una persona (primer toque o tecla) y nunca para robots
      const og = origenVisita();
      if (location.hostname === 'limonplanes.com' && !esRobot) alInteractuar(() => {
        aTiempo(sb.rpc('contar_apertura', { p_city: C.city }), 4000).catch(() => { });
        if (og) window.limonContar('origen:' + og);
      });
      const [tax, evs, srcs, cuts] = await Promise.all([loadTaxonomy(), loadEvents(), loadSources(), loadClosures()]);
      window.limonAudit = () => loadAudit().catch(() => null);  // auditoría de cobertura: solo se pide al abrir «Fuentes»
      centerOn(evs);
      const last = srcs.map((s) => s.last_run_at).filter(Boolean).sort().pop();
      const meta = {
        eventos: evs.length,
        fuentes: srcs,
        multifuente: evs.filter((e) => e.fuentes.length > 1).length,
        sin_categoria: evs.filter((e) => !e.cats.length || (e.cats.length === 1 && e.cats[0] === 'sin_categoria')).length,
        generado: last ? new Date(last).toLocaleString('es-ES', { dateStyle: 'long', timeStyle: 'short' }) : 'sin datos'
      };
      sp(0.9);
      // startApp (js/app.js) carga js/inicio.js y devuelve la app cuando ha terminado de arrancar
      app = await startApp({ eventos: evs, meta, closures: cuts, audit: undefined, city: CITY, cities: CITIES }, tax, sync);
      wireAccount();
      // los planes ya están pintados: la pantalla de carga se va en ese mismo momento (antes esperaba hasta 0,9 s más)
      requestAnimationFrame(() => { sp(1); const s = document.getElementById('splash'); if (s) s.classList.add('out'); });
    } catch (e) {
      console.error(e);
      $('pt-h').textContent = 'No se han podido cargar los planes';
      $('pt-lead').textContent = 'Revisa tu conexión y recarga la página.';
      // si se acaba de cambiar de zona, deja volver a la anterior (que puede estar guardada para usarla sin conexión)
      try {
        const prev = localStorage.getItem('bureo.city.prev'), cur = localStorage.getItem('bureo.city');
        if (prev && prev !== cur) {
          const b = document.createElement('button'); b.className = 'btn'; b.style.marginTop = '12px'; b.textContent = 'Volver a la zona anterior';
          b.onclick = () => { try { localStorage.setItem('bureo.city', prev); localStorage.removeItem('bureo.city.prev'); } catch (x) { } location.href = location.pathname; };
          $('pt-lead').after(b);
        }
      } catch (x) { }
      if (window.limonSplash) window.limonSplash(1);
    }
  };
})();
