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


def test_generic_nir_high_reflectance_red_dots():
    """Generic NIR path excludes water floor and emits contact_id red-dot points."""
    from app.services.shape_search_service import _run_nir_high_reflectance_detect

    h = w = 96
    nir = np.full((h, w), 0.025, dtype=np.float64)  # water floor
    # Compact high-NIR object (not a cloud sheet)
    nir[42:50, 40:55] = 0.38
    bands = {"nir": nir}
    bounds = [52.8, 26.5, 53.0, 26.7]
    aoi = {
        "type": "Polygon",
        "coordinates": [
            [
                [52.81, 26.51],
                [52.99, 26.51],
                [52.99, 26.69],
                [52.81, 26.69],
                [52.81, 26.51],
            ]
        ],
    }

    out = _run_nir_high_reflectance_detect(
        bands=bands,
        used_bounds=bounds,
        aoi=aoi,
        collection=None,
        confidence_min=0.2,
        max_results=20,
    )
    assert out["mode"] == "generic_nir_high_reflectance"
    assert out["count"] >= 1
    cents = [
        f
        for f in out["geojson"]["features"]
        if f["properties"].get("geom_role") == "centroid"
    ]
    assert cents
    assert cents[0]["properties"].get("contact_id") == 1
    assert cents[0]["properties"].get("band") == "NIR"
    assert "NIR" in out["formula"]


def test_generic_nir_requires_band():
    from app.services.shape_search_service import _run_nir_high_reflectance_detect

    with pytest.raises(ShapeSearchError, match="NIR band"):
        _run_nir_high_reflectance_detect(
            bands={"red": np.zeros((8, 8), dtype=np.float64)},
            used_bounds=[0.0, 0.0, 1.0, 1.0],
            aoi={"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]},
            collection=None,
            confidence_min=0.2,
            max_results=10,
        )
