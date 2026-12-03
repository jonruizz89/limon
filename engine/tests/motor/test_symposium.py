"""Conector de agendas municipales Symposium (eventos.murcia.es): mapa del sitio + JSON-LD de cada ficha, con memoria."""
import datetime as dt, json, os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'src', 'generic'))
os.environ.setdefault('SUPABASE_URL', 'http://x'); os.environ.setdefault('SUPABASE_SECRET', 'x')
import connectors as C  # noqa: E402

HOY = dt.date.today()
F = (HOY + dt.timedelta(days=5)).isoformat()
P = (HOY - dt.timedelta(days=5)).isoformat()
SITEMAP = ('<urlset><url><loc>https://eventos.murcia.es/200001/detail/concierto.html</loc></url>'
           '<url><loc>https://eventos.murcia.es/100001/detail/pasado.html</loc></url><url><loc>https://eventos.murcia.es/es/agenda</loc></url></urlset>')
def ficha(nombre, dia):
    ld = {'@context': 'https://schema.org', '@type': 'Event', 'name': nombre, 'startDate': f'{dia}T20:00:00+01:00',
          'location': {'@type': 'Place', 'name': 'Teatro Circo, Calle Enrique Villar, Murcia'}}
    return f'<html><script type="application/ld+json">{json.dumps(ld)}</script></html>'


class Symposium(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(); os.environ['BUREO_RAW'] = self.tmp; os.environ['BUREO_CITY'] = 'murcia'
        self.pedidas = []
        def fetch(url, **k):
            self.pedidas.append(url)
            if url.endswith('sitemap.xml'): return 200, 'xml', SITEMAP, url
            if '/200001/' in url: return 200, 'html', ficha('Folkfest', F), url
            if '/100001/' in url: return 200, 'html', ficha('Ya pasó', P), url
            return 404, '', '', url
        C.fetch = fetch

    def test_lee_fichas_vigentes_y_recuerda(self):
        evs = C.symp_read({'method': 'symposium', 'base': 'https://eventos.murcia.es'})
        self.assertEqual([e['titulo'] for e in evs], ['Folkfest'])
        self.assertEqual(evs[0]['inicio'], F); self.assertEqual(evs[0]['hora'], '20:00')
        self.assertTrue(evs[0]['url'].endswith('/200001/detail/concierto.html'))
        self.assertEqual(evs[0]['lugar'], 'Teatro Circo')
        self.assertEqual(evs[0]['direccion'], 'Calle Enrique Villar, Murcia')
        n = len(self.pedidas)
        evs2 = C.symp_read({'method': 'symposium', 'base': 'https://eventos.murcia.es'})
        self.assertEqual([e['titulo'] for e in evs2], ['Folkfest'])
        self.assertEqual(len(self.pedidas) - n, 1, 'la segunda noche solo pide el mapa del sitio, no las fichas ya leídas')

    def test_sin_mapa_no_borra_lo_anterior(self):
        C.fetch = lambda url, **k: (500, '', '', url)
        self.assertIsNone(C.symp_read({'method': 'symposium', 'base': 'https://eventos.murcia.es'}))

    def test_lugar_solo_ciudad(self):
        ev = C._symp_lugar({'lugar': 'Murcia, España'})
        self.assertIsNone(ev['lugar']); self.assertEqual(ev['direccion'], 'Murcia, España')

    def test_solo_cubre_murcia(self):
        self.assertTrue(C.symp_match({'name': 'Murcia'}))
        self.assertIsNone(C.symp_match({'name': 'Madrid'}))


if __name__ == '__main__':
    unittest.main()
