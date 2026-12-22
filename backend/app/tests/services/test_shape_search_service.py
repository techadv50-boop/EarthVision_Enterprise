"""Unit tests for KML parse + shape search helpers."""

from __future__ import annotations

import base64

import numpy as np
import pytest

from app.services.shape_search_service import (
    ShapeSearchError,
    parse_kml_bytes,
    parse_vector_base64,
    _object_mask,
    _water_mask,
)


SAMPLE_KML = b"""<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>Carrier</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>
              67.00,24.00,0 67.02,24.00,0 67.02,24.005,0 67.00,24.005,0 67.00,24.00,0
            </coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>
"""


def test_parse_kml_polygon():
    fc = parse_kml_bytes(SAMPLE_KML)
    assert fc["type"] == "FeatureCollection"
    assert len(fc["features"]) == 1
    assert fc["features"][0]["geometry"]["type"] == "Polygon"
    assert fc["features"][0]["properties"]["name"] == "Carrier"


def test_parse_vector_base64_kml():
    b64 = base64.b64encode(SAMPLE_KML).decode("ascii")
    fc = parse_vector_base64(content_base64=b64, format_hint="kml")
    assert len(fc["features"]) == 1


def test_parse_rejects_empty():
    with pytest.raises(ShapeSearchError):
        parse_kml_bytes(b"<kml xmlns='http://www.opengis.net/kml/2.2'><Document/></kml>")


def test_water_and_object_masks():
    h, w = 64, 64
    green = np.ones((h, w), dtype=np.float32) * 0.2
    nir = np.ones((h, w), dtype=np.float32) * 0.05
    # Right half brighter NIR → land-ish
    nir[:, w // 2 :] = 0.6
    green[:, w // 2 :] = 0.15
    red = green.copy()
    blue = green.copy()
    # Bright deck blob on "water" (left)
    red[20:28, 10:30] = 0.9
    green[20:28, 10:30] = 0.85
    blue[20:28, 10:30] = 0.8
    bands = {"red": red, "green": green, "blue": blue, "nir": nir}
    water = _water_mask(bands)
    assert water[:, : w // 2].mean() > 0.5
    objects = _object_mask(bands, water)
    assert objects[20:28, 10:30].mean() > 0.3
