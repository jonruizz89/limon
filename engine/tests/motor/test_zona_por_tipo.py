"""Zona de un plan a partir de lo que devuelve OpenStreetMap (geo.Geo.district), incluida la zona por tipo de lugar (Murcia)."""
import os, sys, tempfile, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'src', 'generic'))
os.environ.setdefault('SUPABASE_URL', 'http://x'); os.environ.setdefault('SUPABASE_SECRET', 'x')
import geo  # noqa: E402

MURCIA = {'id': 'murcia', 'name': 'Murcia', 'lat': 37.99, 'lng': -1.13, 'districts': ['Centro', 'Barrios', 'Pedanías'],
          'features': {'barrios': {'La Catedral': 'Centro', 'San Bartolomé': 'Centro'},
                       'zona_por_tipo': {'suburb': 'Pedanías', 'city_district': 'Pedanías', 'village': 'Pedanías', 'neighbourhood': 'Barrios'}}}


class ZonaPorTipo(unittest.TestCase):
    def setUp(self):
        self.g = geo.Geocoder(MURCIA)

    def test_barrio_del_casco(self):
        self.assertEqual(self.g.district({'neighbourhood': 'La Catedral', 'city': 'Murcia'}), 'Centro')

    def test_otro_barrio_de_la_ciudad(self):
        self.assertEqual(self.g.district({'neighbourhood': 'Vistabella', 'city': 'Murcia'}), 'Barrios')

    def test_pedania(self):
        self.assertEqual(self.g.district({'neighbourhood': 'Torre de la Manresa', 'suburb': 'Puente Tocinos', 'city': 'Murcia'}), 'Pedanías')

    def test_sin_zona_por_tipo_no_cambia_nada(self):
        g = geo.Geocoder({**MURCIA, 'features': {}})
        self.assertIsNone(g.district({'neighbourhood': 'Vistabella'}))


if __name__ == '__main__':
    unittest.main()
