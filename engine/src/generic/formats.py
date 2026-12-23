"""Paso 3 · Lectores genéricos: schema.org/Event (JSON-LD), iCal, RSS/Atom, datos abiertos (CSV/JSON) y lectura con IA.

Todos devuelven eventos «crudos» con el mismo formato:
  {titulo, inicio, fin, hora, lugar, direccion, municipio, precio, gratis, url, descripcion, imagen, lat, lng}
con fechas YYYY-MM-DD. La normalización final (ventana de fechas, municipio, duplicados) la hace extract.py.
"""
import csv, datetime as dt, hashlib, html, io, json, os, re, unicodedata, urllib.parse
from zoneinfo import ZoneInfo
import xml.etree.ElementTree as ET
from lib import tool_call, fold

TZ = ZoneInfo('Europe/Madrid')


def clean(t, n=None):
    t = re.sub(r'<[^>]+>', ' ', html.unescape(html.unescape(str(t or ''))))
    t = re.sub(r'\s+', ' ', t).strip()
    return t[:n] if n else t


def parse_when(v):
    """'2026-10-20', '2026-10-20T19:30:00+02:00', '20261020T193000Z' → (fecha, hora 'HH:MM' o None)."""
    if not v:
        return None, None
    s = str(v).strip()
    m = re.match(r'^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$', s)
    if m:
        y, mo, d, hh, mi, _, z = m.groups()
        if hh is None:
            return f'{y}-{mo}-{d}', None
        t = dt.datetime(int(y), int(mo), int(d), int(hh), int(mi))
        if z and not (t.hour or t.minute):
            return f'{y}-{mo}-{d}', None  # medianoche UTC = «solo la fecha»: no es la 01:00 o las 02:00 de aquí
        if z:
            t = t.replace(tzinfo=dt.timezone.utc).astimezone(TZ)
        return t.date().isoformat(), (t.strftime('%H:%M') if (t.hour or t.minute) else None)
    try:
        t = dt.datetime.fromisoformat(s.replace('Z', '+00:00'))
        if t.tzinfo and not t.utcoffset() and not (t.hour or t.minute or t.second):
            return t.date().isoformat(), None  # medianoche UTC = «solo la fecha» (salía como 01:00 o 02:00)
        if t.tzinfo:
            t = t.astimezone(TZ)
        hora = t.strftime('%H:%M') if (len(s) > 10 and (t.hour or t.minute)) else None
        return t.date().isoformat(), hora
    except ValueError:
        m = re.search(r'(\d{4})-(\d{2})-(\d{2})', s)
        if m:
            return m.group(0), None
        m = re.search(r'(\d{1,2})/(\d{1,2})/(\d{4})', s)
        if m:
            return f'{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}', None
    return None, None


# ---------- schema.org/Event en JSON-LD
def _walk(o):
    if isinstance(o, list):
        for x in o:
            yield from _walk(x)
    elif isinstance(o, dict):
        t = o.get('@type')
        ts = t if isinstance(t, list) else [t]
        if any(isinstance(x, str) and x.endswith('Event') for x in ts):
            yield o
        for k in ('@graph', 'itemListElement', 'item', 'subEvent', 'event', 'events'):
            if k in o:
                yield from _walk(o[k])


def _is_now(v):
    """¿La fecha es «ahora mismo» (con segundos)? Señal de que la web no tiene la fecha real en el JSON-LD."""
    m = re.match(r'^\d{4}-\d\d-\d\dT\d\d:\d\d:(\d\d)', str(v or ''))
    if not m or m.group(1) == '00':
        return False
    try:
        t = dt.datetime.fromisoformat(str(v).replace('Z', '+00:00'))
        now = dt.datetime.now(t.tzinfo) if t.tzinfo else dt.datetime.now()
        return abs((t - now).total_seconds()) < 3 * 3600
    except ValueError:
        return False


def jsonld_events(blocks, base):
    out = []
    for b in blocks:
        try:
            data = json.loads(b.strip().rstrip(';'))
        except ValueError:
            try:
                data = json.loads(re.sub(r'[\x00-\x1f]', ' ', b))
            except ValueError:
                continue
        for e in _walk(data):
            ini, hora = parse_when(e.get('startDate'))
            fin, _ = parse_when(e.get('endDate'))
            if _is_now(e.get('startDate')):  # algunas webs ponen la hora a la que se genera la página
                m = re.search(r'(20\d\d)-(\d\d)-(\d\d)(?:-(\d\d)-(\d\d))?', str(e.get('url') or '') + ' ' + base)
                if not m:
                    continue
                ini = fin = f'{m.group(1)}-{m.group(2)}-{m.group(3)}'
                hora = f'{m.group(4)}:{m.group(5)}' if m.group(4) else None
            if not ini or not e.get('name'):
                continue
            loc = e.get('location') or e.get('Location') or {}  # Fundación Unicaja lo escribe con mayúscula
            if isinstance(loc, list):
                loc = loc[0] if loc else {}
            if isinstance(loc, str):
                loc = {'name': loc}
            addr = loc.get('address') or {}
            if isinstance(addr, str):
                addr = {'streetAddress': addr}
            # «Sala María Cristina (C. Marqués de Valdecañas, 2)» como nombre y como dirección: se separan
            m = re.match(r'^(.+?)\s*\(([^()]*\d[^()]*)\)\s*$', str(loc.get('name') or ''))
            if m and (not addr.get('streetAddress') or addr.get('streetAddress') == loc.get('name')):
                loc = dict(loc, name=m.group(1)); addr = dict(addr, streetAddress=m.group(2))
            geo = loc.get('geo') or {}
            offers = e.get('offers') or {}
            if isinstance(offers, list):
                offers = offers[0] if offers else {}
            price = offers.get('price') if isinstance(offers, dict) else None
            # algunas agendas (Bizkaimusic) ponen price «0» en todo, también en conciertos «CON ENTRADA DE PAGO»: ahí manda el texto
            free = e.get('isAccessibleForFree') in (True, 'true', 'True') or (
                str(price) in ('0', '0.0', '0.00') and not re.search(r'\bde pago\b', str(e.get('description') or ''), re.I))
            img = e.get('image')
            if isinstance(img, list):
                img = img[0] if img else None
            if isinstance(img, dict):
                img = img.get('url')
            out.append({
                'titulo': clean(e.get('name'), 300), 'inicio': ini, 'fin': fin or ini, 'hora': hora,
                'lugar': clean(loc.get('name'), 200) or None,
                'direccion': clean(addr.get('streetAddress'), 200) or None,
                'municipio': clean(addr.get('addressLocality'), 80) or None,
                'precio': (f'{price} €' if price not in (None, '') and str(price) not in ('0', '0.0', '0.00') and not free else None), 'gratis': free,
                'url': urllib.parse.urljoin(base, e.get('url') or '') if e.get('url') else base,
                'descripcion': clean(e.get('description'), 600) or None, 'imagen': img if isinstance(img, str) else None,
                'lat': _num(geo.get('latitude')), 'lng': _num(geo.get('longitude')),
            })
    # webs que publican «sin hora» como la medianoche UTC ya pasada a hora local (01:00 o 02:00): si varias citas de la misma
    # página empiezan justo a esa hora, no es una hora de verdad (Donostia Kultura)
    for h in ('01:00', '02:00'):
        if sum(1 for e in out if e['hora'] == h) >= 3:
            for e in out:
                if e['hora'] == h:
                    e['hora'] = None
    return out


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


# ---------- iCal
def ical_events(text, base):
    text = re.sub(r'\r?\n[ \t]', '', text)  # líneas plegadas
    out = []
    for blk in re.findall(r'BEGIN:VEVENT(.*?)END:VEVENT', text, re.S):
        f = {}
        for line in blk.strip().splitlines():
            if ':' not in line:
                continue
            k, v = line.split(':', 1)
            f.setdefault(k.split(';')[0].upper(), v)
        ini, hora = parse_when(f.get('DTSTART'))
        fin, _ = parse_when(f.get('DTEND'))
        if not ini or not f.get('SUMMARY'):
            continue
        if fin and fin > ini and 'T' not in (f.get('DTEND') or '') and 'VALUE=DATE' in blk:
            fin = (dt.date.fromisoformat(fin) - dt.timedelta(days=1)).isoformat()  # DTEND de día completo es exclusivo
        un = lambda s: (s or '').replace('\\n', ' ').replace('\\,', ',').replace('\\;', ';')
        out.append({'titulo': clean(un(f.get('SUMMARY')), 300), 'inicio': ini, 'fin': fin or ini, 'hora': hora,
                    'lugar': clean(un(f.get('LOCATION')), 200) or None, 'direccion': None, 'municipio': None, 'precio': None, 'gratis': False,
                    'url': f.get('URL') or base, 'descripcion': clean(un(f.get('DESCRIPTION')), 600) or None, 'imagen': None,
                    'lat': None, 'lng': None})
    return out


# ---------- RSS / Atom: los ítems se pasan a la IA (casi nunca traen la fecha del evento en un campo propio)
def feed_items(text):
    try:
        root = ET.fromstring(text.encode() if isinstance(text, str) else text)
    except ET.ParseError:
        return []
    items = []
    for it in root.iter():
        tag = it.tag.split('}')[-1]
        if tag not in ('item', 'entry'):
            continue
        g = lambda n: next((c for c in it if c.tag.split('}')[-1] == n), None)
        link = g('link')
        href = (link.get('href') if link is not None and link.get('href') else (link.text if link is not None else '')) or ''
        title = g('title')
        # ojo: un elemento de ElementTree sin hijos es «falso», así que no vale «a or b»: se elige el primero que exista
        desc = next((d for d in (g('description'), g('summary'), g('content'), g('encoded')) if d is not None and (d.text or '').strip()), None)
        items.append(f"{clean(title.text if title is not None else '', 200)} ‹{href.strip()}›\n{clean(desc.text if desc is not None else '', 700)}")
    return items


# ---------- datos abiertos (CSV / JSON): la IA decide una vez qué columna es qué y se guarda en la receta
MAP_TOOL = {'name': 'mapa_columnas', 'description': 'Qué columna del conjunto de datos corresponde a cada campo.',
            'input_schema': {'type': 'object', 'required': ['es_agenda'], 'properties': {
                'es_agenda': {'type': 'boolean', 'description': 'true si cada fila es un evento o actividad con fecha'},
                **{k: {'type': ['string', 'null'], 'description': d} for k, d in (
                    ('titulo', 'columna del título'), ('inicio', 'columna de la fecha (y hora) de inicio'), ('fin', 'columna de la fecha de fin'),
                    ('hora', 'columna de la hora, si va aparte'), ('lugar', 'columna del lugar o recinto'), ('direccion', 'columna de la dirección'),
                    ('municipio', 'columna del municipio'), ('precio', 'columna del precio'), ('gratis', 'columna que indica si es gratis'),
                    ('url', 'columna con el enlace a la ficha'), ('descripcion', 'columna de la descripción'), ('lat', 'columna de la latitud'),
                    ('lng', 'columna de la longitud'), ('ruta', 'si es JSON: clave o ruta con puntos hasta la lista de eventos (ej.: data.items)'))}}}}


def table_rows(text, ct):
    """Filas (lista de dicts) de un CSV o JSON."""
    t = text.strip()
    if t.startswith('{') or t.startswith('['):
        try:
            data = json.loads(t)
        except ValueError:
            return [], None
        return data, 'json'
    try:
        dialect = csv.Sniffer().sniff(t[:4000], delimiters=',;\t|')
    except csv.Error:
        dialect = csv.excel
    return list(csv.DictReader(io.StringIO(t), dialect=dialect)), 'csv'


def dig(data, ruta):
    for k in (ruta or '').split('.'):
        if not k:
            continue
        if isinstance(data, dict):
            data = data.get(k)
        elif isinstance(data, list) and k.isdigit():
            data = data[int(k)]
    return data if isinstance(data, list) else []


def guess_mapping(sample, kind):
    shown = json.dumps(sample, ensure_ascii=False)[:6000]
    return tool_call('Analizas conjuntos de datos abiertos de agenda de eventos. Indica qué columna o clave corresponde a cada campo '
                     '(usa el nombre exacto que aparece) o null si no existe.', f'Formato: {kind}\nMuestra:\n{shown}', MAP_TOOL, max_tokens=1500)


def mapped_events(rows, m, base, distritos=None):
    """Filas de datos abiertos → eventos, según el mapa de columnas `m`. Además de las columnas que propone la IA admite dos
    que se ponen a mano en la receta: `lugar2` (columna del lugar cuando la primera viene vacía) y `distrito` (columna con el
    distrito oficial; solo se acepta si es uno de `distritos`, los de la ciudad, y se devuelve con su nombre exacto)."""
    out = []
    g = lambda r, k: (r.get(m[k]) if m.get(k) and isinstance(r, dict) else None)
    plano = lambda t: re.sub(r'[^a-z0-9ñ]+', ' ', ''.join(c for c in unicodedata.normalize('NFD', str(t or '').lower())
                                                           if unicodedata.category(c) != 'Mn')).strip()
    oficiales = {plano(d): d for d in (distritos or [])}
    for r in rows:
        ini, hora = parse_when(g(r, 'inicio'))
        if not ini or not g(r, 'titulo'):
            continue
        fin, _ = parse_when(g(r, 'fin'))
        gr = str(g(r, 'gratis') or '').lower()
        out.append({'titulo': clean(g(r, 'titulo'), 300), 'inicio': ini, 'fin': fin or ini, 'hora': clean(g(r, 'hora'), 40) or hora,
                    'lugar': clean(g(r, 'lugar'), 200) or clean(g(r, 'lugar2'), 200) or None,
                    'direccion': clean(g(r, 'direccion'), 200) or None, 'distrito': oficiales.get(plano(g(r, 'distrito'))),
                    'municipio': clean(g(r, 'municipio'), 80) or None, 'precio': clean(g(r, 'precio'), 80) or None,
                    'gratis': gr in ('1', 'true', 'si', 'sí', 'yes', 'gratis', 'gratuito', 'doan', 'dohainik'),
                    'url': clean(g(r, 'url'), 500) or base, 'descripcion': clean(g(r, 'descripcion'), 600) or None, 'imagen': None,
                    'lat': _num(g(r, 'lat')), 'lng': _num(g(r, 'lng'))})
    return out


# ---------- lectura con IA de una página sin formato estructurado
EXTRACT_TOOL = {'name': 'guardar_eventos', 'description': 'Guarda los eventos que aparecen en la página.',
                'input_schema': {'type': 'object', 'required': ['eventos'], 'properties': {
                    'eventos': {'type': 'array', 'items': {'type': 'object', 'required': ['titulo', 'inicio'], 'properties': {
                        'titulo': {'type': 'string'},
                        'inicio': {'type': 'string', 'description': 'YYYY-MM-DD, tal como aparece en el texto. Si el texto no da una fecha concreta para ese evento, no lo incluyas (nunca pongas la de hoy por defecto)'},
                        'fin': {'type': ['string', 'null'], 'description': 'YYYY-MM-DD si dura varios días'},
                        'hora': {'type': ['string', 'null'], 'description': 'Hora de INICIO (HH:MM) o «23:00 a 06:00»; nunca solo la de cierre'},
                        'lugar': {'type': ['string', 'null']},
                        'direccion': {'type': ['string', 'null']},
                        'municipio': {'type': ['string', 'null'], 'description': 'Si la página lo indica'},
                        'precio': {'type': ['string', 'null']},
                        'gratis': {'type': 'boolean'},
                        'url': {'type': ['string', 'null'], 'description': 'Enlace a la ficha del evento (los enlaces van entre ‹ ›)'},
                        'descripcion': {'type': ['string', 'null'], 'description': 'Hasta 2 frases, tal como viene'}}}},
                    'siguiente': {'type': ['string', 'null'], 'description': 'Enlace a la página siguiente del listado, si lo hay'}}}}


# ---------- Caché de lecturas con IA: si el texto de la página no ha cambiado, se reutiliza lo que leyó la IA la última vez
# (hasta IA_CACHE_DIAS días, para que el año deducido y lo ya pasado se vuelvan a mirar de vez en cuando).
IA_CACHE_DIAS = int(os.environ.get('BUREO_IA_CACHE_DIAS', '6'))
_IA = {}


def _ia_file(city_name):
    nombre = os.environ.get('BUREO_CITY') or re.sub(r'[^a-z0-9]+', '_', fold(city_name))
    return os.path.join(os.environ.get('BUREO_RAW', 'raw'), 'ia_' + nombre + '.json')


def _ia_load(city_name):
    if city_name not in _IA:
        try:
            with open(_ia_file(city_name)) as fh:
                _IA[city_name] = json.load(fh)
        except (OSError, ValueError):
            _IA[city_name] = {}
    return _IA[city_name]


def _ia_key(user):
    return hashlib.sha256(user.encode()).hexdigest()[:32]


def ia_cache_get(city_name, user):
    c = _ia_load(city_name).get(_ia_key(user))
    if not c:
        return None
    try:
        edad = (dt.date.today() - dt.date.fromisoformat(c['d'])).days
    except (KeyError, ValueError):
        return None
    if edad > IA_CACHE_DIAS:
        return None
    IA_STATS['reusadas'] += 1
    return c['out']


def ia_cache_put(city_name, user, out):
    cache = _ia_load(city_name)
    hoy = dt.date.today()
    for k in [k for k, v in cache.items() if (hoy - dt.date.fromisoformat(v.get('d', '2000-01-01'))).days > 14]:
        del cache[k]
    cache[_ia_key(user)] = {'d': hoy.isoformat(), 'out': out}
    IA_STATS['nuevas'] += 1
    try:
        os.makedirs(os.path.dirname(_ia_file(city_name)) or '.', exist_ok=True)
        with open(_ia_file(city_name), 'w') as fh:
            json.dump(cache, fh, ensure_ascii=False)
    except OSError:
        pass


IA_STATS = {'reusadas': 0, 'nuevas': 0}


def llm_events(text, base, city_name, today):
    if len(text) < 200:
        return [], None
    system = (f'Hoy es {today}. Extraes eventos de páginas de agenda de {city_name} para Limón. Devuelve solo eventos concretos con fecha '
              '(conciertos, obras, exposiciones, talleres, visitas, fiestas, deportes…), no noticias ni convocatorias de subvenciones. '
              'Si un año no aparece, deduce el más cercano a hoy. No inventes nada que no esté en el texto.')
    user = f'Página: {base}\n\n{text[:14000]}'
    out = ia_cache_get(city_name, user)
    if out is None:
        out = tool_call(system, user, EXTRACT_TOOL, max_tokens=8000) or {}
        if out.get('eventos'):
            ia_cache_put(city_name, user, out)
    if not isinstance(out, dict):
        out = {}
    lista = out.get('eventos') or []
    if isinstance(lista, str):  # a veces la IA devuelve la lista como texto JSON (y así se guardó en la caché)
        try:
            lista = json.loads(lista)
        except ValueError:
            lista = []
    evs = []
    for e in lista if isinstance(lista, list) else []:
        if not isinstance(e, dict):
            continue
        ini, _ = parse_when(e.get('inicio')); fin, _ = parse_when(e.get('fin'))
        if not ini or not e.get('titulo'):
            continue
        evs.append({'titulo': clean(e['titulo'], 300), 'inicio': ini, 'fin': fin or ini, 'hora': clean(e.get('hora'), 40) or None,
                    'lugar': clean(e.get('lugar'), 200) or None, 'direccion': clean(e.get('direccion'), 200) or None,
                    'municipio': clean(e.get('municipio'), 80) or None, 'precio': clean(e.get('precio'), 80) or None,
                    'gratis': bool(e.get('gratis')), 'url': urllib.parse.urljoin(base, e['url']) if e.get('url') else base,
                    'descripcion': clean(e.get('descripcion'), 600) or None, 'imagen': None, 'lat': None, 'lng': None})
    nxt = out.get('siguiente')
    return evs, (urllib.parse.urljoin(base, nxt) if nxt else None)
