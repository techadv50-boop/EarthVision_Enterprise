"""AOI shape / object search for Host SDK plugins.

Modes:
1. **template** — user supplies KML/KMZ (or GeoJSON) of a reference outline;
   Host finds similar shapes inside the AOI using contour Hu-moments + aspect.
2. **generic (NIR-first)** — no template; Host immediately uses the scene **NIR**
   band. Water and cloud sit in characteristic low / sheet-bright NIR ranges;
   compact high-NIR objects (ships, decks, other non-water targets) are marked
   with **red-dot** centroids (``contact_id``) for Host Leaflet presentation.

Plugins never touch Leaflet — they call ``host.runShapeSearch``; the Host
presents ``vector_geojson``.
"""

from __future__ import annotations

import base64
import io
import math
import zipfile
import xml.etree.ElementTree as ET
from typing import Any

import numpy as np
from loguru import logger

try:
    import cv2
except ImportError:  # pragma: no cover
    cv2 = None  # type: ignore


class ShapeSearchError(ValueError):
    """Invalid input or search failure."""


_KML_NS = {
    "kml": "http://www.opengis.net/kml/2.2",
    "gx": "http://www.google.com/kml/ext/2.2",
}


def _strip_ns(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[-1]
    return tag


def parse_kml_bytes(raw: bytes) -> dict[str, Any]:
    """Parse KML bytes into a GeoJSON FeatureCollection."""
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise ShapeSearchError(f"invalid KML XML: {exc}") from exc

    features: list[dict[str, Any]] = []

    def coords_from_text(text: str | None) -> list[list[float]]:
        if not text:
            return []
        pts: list[list[float]] = []
        for token in text.replace("\n", " ").split():
            parts = token.split(",")
            if len(parts) < 2:
                continue
            try:
                lon = float(parts[0])
                lat = float(parts[1])
            except ValueError:
                continue
            pts.append([lon, lat])
        return pts

    def walk(node: ET.Element, name_hint: str | None = None) -> None:
        tag = _strip_ns(node.tag)
        local_name = name_hint
        if tag == "name" and node.text:
            local_name = node.text.strip()
        if tag == "Placemark":
            pm_name = local_name
            for child in node:
                if _strip_ns(child.tag) == "name" and child.text:
                    pm_name = child.text.strip()
            for child in node:
                walk(child, pm_name)
            return
        if tag == "Point":
            for child in node:
                if _strip_ns(child.tag) == "coordinates":
                    pts = coords_from_text(child.text)
                    if pts:
                        features.append(
                            {
                                "type": "Feature",
                                "properties": {"name": local_name or "point", "source": "kml"},
                                "geometry": {"type": "Point", "coordinates": pts[0]},
                            }
                        )
            return
        if tag in ("LineString", "LinearRing"):
            for child in node:
                if _strip_ns(child.tag) == "coordinates":
                    pts = coords_from_text(child.text)
                    if len(pts) >= 2:
                        gtype = "LineString" if tag == "LineString" else "LineString"
                        features.append(
                            {
                                "type": "Feature",
                                "properties": {
                                    "name": local_name or tag.lower(),
                                    "source": "kml",
                                    "ring": tag == "LinearRing",
                                },
                                "geometry": {"type": gtype, "coordinates": pts},
                            }
                        )
            return
        if tag == "Polygon":
            outer: list[list[float]] = []
            holes: list[list[list[float]]] = []
            for child in node:
                ctag = _strip_ns(child.tag)
                if ctag == "outerBoundaryIs":
                    for ring in child.iter():
                        if _strip_ns(ring.tag) == "coordinates":
                            outer = coords_from_text(ring.text)
                elif ctag == "innerBoundaryIs":
                    for ring in child.iter():
                        if _strip_ns(ring.tag) == "coordinates":
                            hole = coords_from_text(ring.text)
                            if hole:
                                holes.append(hole)
            if len(outer) >= 3:
                if outer[0] != outer[-1]:
                    outer = outer + [outer[0]]
                rings = [outer] + [
                    (h + [h[0]] if h and h[0] != h[-1] else h) for h in holes
                ]
                features.append(
                    {
                        "type": "Feature",
                        "properties": {"name": local_name or "polygon", "source": "kml"},
                        "geometry": {"type": "Polygon", "coordinates": rings},
                    }
                )
            return
        for child in node:
            walk(child, local_name)

    walk(root)
    if not features:
        raise ShapeSearchError("KML contained no Point/LineString/Polygon geometries")
    return {"type": "FeatureCollection", "features": features}


def parse_vector_bytes(*, data: bytes, format_hint: str) -> dict[str, Any]:
    """Parse KML, KMZ, or GeoJSON bytes into a FeatureCollection."""
    fmt = (format_hint or "").strip().lower().lstrip(".")
    if fmt in ("kmz", "application/vnd.google-earth.kmz"):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as zf:
                names = [n for n in zf.namelist() if n.lower().endswith(".kml")]
                if not names:
                    raise ShapeSearchError("KMZ has no .kml entry")
                return parse_kml_bytes(zf.read(names[0]))
        except zipfile.BadZipFile as exc:
            raise ShapeSearchError("invalid KMZ (not a zip)") from exc
    if fmt in ("kml", "application/vnd.google-earth.kml+xml", "text/xml"):
        return parse_kml_bytes(data)
    if fmt in ("geojson", "json", "application/geo+json", "application/json"):
        import json

        try:
            doc = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ShapeSearchError(f"invalid GeoJSON: {exc}") from exc
        if doc.get("type") == "FeatureCollection":
            return doc
        if doc.get("type") == "Feature":
            return {"type": "FeatureCollection", "features": [doc]}
        if doc.get("type") in ("Polygon", "Point", "LineString", "MultiPolygon"):
            return {
                "type": "FeatureCollection",
                "features": [
                    {
                        "type": "Feature",
                        "properties": {"source": "geojson"},
                        "geometry": doc,
                    }
                ],
            }
        raise ShapeSearchError("GeoJSON must be Feature, FeatureCollection, or geometry")
    # Sniff
    head = data[:4]
    if head[:2] == b"PK":
        return parse_vector_bytes(data=data, format_hint="kmz")
    if b"<kml" in data[:2000].lower() or b"<KML" in data[:2000]:
        return parse_kml_bytes(data)
    return parse_vector_bytes(data=data, format_hint="geojson")


def parse_vector_base64(*, content_base64: str, format_hint: str) -> dict[str, Any]:
    try:
        raw = base64.b64decode(content_base64, validate=False)
    except Exception as exc:  # noqa: BLE001
        raise ShapeSearchError("invalid base64 vector payload") from exc
    if len(raw) < 8:
        raise ShapeSearchError("vector payload too small")
    if len(raw) > 12_000_000:
        raise ShapeSearchError("vector payload too large (max 12 MB)")
    return parse_vector_bytes(data=raw, format_hint=format_hint)


def _aoi_bbox(aoi: dict[str, Any] | None, bbox: list[float] | None) -> list[float]:
    if aoi and aoi.get("type") == "Polygon":
        try:
            from shapely.geometry import shape

            geom = shape(aoi)
            if not geom.is_empty:
                minx, miny, maxx, maxy = geom.bounds
                return [float(minx), float(miny), float(maxx), float(maxy)]
        except Exception:  # noqa: BLE001
            pass
    if bbox and len(bbox) == 4:
        return [float(x) for x in bbox]
    raise ShapeSearchError("AOI polygon or bbox is required")


def _lonlat_to_px(
    lon: float,
    lat: float,
    bounds: list[float],
    width: int,
    height: int,
) -> tuple[int, int]:
    west, south, east, north = bounds
    if east == west or north == south:
        return 0, 0
    x = int(round((lon - west) / (east - west) * (width - 1)))
    y = int(round((north - lat) / (north - south) * (height - 1)))
    return max(0, min(width - 1, x)), max(0, min(height - 1, y))


def _px_to_lonlat(
    x: float,
    y: float,
    bounds: list[float],
    width: int,
    height: int,
) -> list[float]:
    west, south, east, north = bounds
    lon = west + (x / max(width - 1, 1)) * (east - west)
    lat = north - (y / max(height - 1, 1)) * (north - south)
    return [float(lon), float(lat)]


def _template_contour_from_geojson(
    fc: dict[str, Any],
    bounds: list[float],
    width: int,
    height: int,
) -> np.ndarray | None:
    """Project first polygon/line from template into pixel contour."""
    feats = fc.get("features") or []
    pts_px: list[list[int]] = []
    for feat in feats:
        geom = (feat or {}).get("geometry") or {}
        gtype = geom.get("type")
        coords = geom.get("coordinates")
        if not coords:
            continue
        if gtype == "Polygon":
            ring = coords[0]
            for lon, lat, *_ in ring:
                x, y = _lonlat_to_px(float(lon), float(lat), bounds, width, height)
                pts_px.append([x, y])
            break
        if gtype == "LineString":
            for lon, lat, *_ in coords:
                x, y = _lonlat_to_px(float(lon), float(lat), bounds, width, height)
                pts_px.append([x, y])
            break
        if gtype == "Point":
            # Expand point into a small diamond as weak template
            lon, lat = float(coords[0]), float(coords[1])
            x, y = _lonlat_to_px(lon, lat, bounds, width, height)
            pts_px = [[x, y - 6], [x + 6, y], [x, y + 6], [x - 6, y], [x, y - 6]]
            break
    if len(pts_px) < 3:
        return None
    arr = np.array(pts_px, dtype=np.int32).reshape(-1, 1, 2)
    # If all points collapse (template far from AOI), treat as shape-only:
    # normalize into a unit box centered in the AOI for Hu moments.
    xs = arr[:, 0, 0]
    ys = arr[:, 0, 1]
    if int(xs.max() - xs.min()) < 2 or int(ys.max() - ys.min()) < 2:
        # Shape descriptor from geographic relative coords
        geo_pts: list[list[float]] = []
        for feat in feats:
            geom = (feat or {}).get("geometry") or {}
            if geom.get("type") == "Polygon":
                geo_pts = [[float(c[0]), float(c[1])] for c in geom["coordinates"][0]]
                break
            if geom.get("type") == "LineString":
                geo_pts = [[float(c[0]), float(c[1])] for c in geom["coordinates"]]
                break
        if len(geo_pts) < 3:
            return None
        g = np.array(geo_pts, dtype=np.float64)
        g -= g.mean(axis=0)
        span = np.max(np.abs(g)) or 1.0
        g = g / span * min(width, height) * 0.25
        g[:, 0] += width / 2
        g[:, 1] += height / 2
        arr = g.astype(np.int32).reshape(-1, 1, 2)
    return arr


def _water_mask(bands: dict[str, np.ndarray]) -> np.ndarray:
    green = bands.get("green")
    nir = bands.get("nir")
    red = bands.get("red")
    blue = bands.get("blue")
    if green is not None and nir is not None:
        with np.errstate(divide="ignore", invalid="ignore"):
            ndwi = (green.astype(np.float32) - nir.astype(np.float32)) / (
                green.astype(np.float32) + nir.astype(np.float32) + 1e-6
            )
        return np.nan_to_num(ndwi, nan=0.0) > 0.12
    # RGB dark-water heuristic
    if red is not None and green is not None and blue is not None:
        rgb = np.stack(
            [red.astype(np.float32), green.astype(np.float32), blue.astype(np.float32)],
            axis=-1,
        )
        # Normalize per-band
        for i in range(3):
            p2, p98 = np.percentile(rgb[:, :, i], [2, 98])
            rgb[:, :, i] = np.clip((rgb[:, :, i] - p2) / max(p98 - p2, 1e-6), 0, 1)
        brightness = rgb.mean(axis=-1)
        return brightness < 0.28
    # Single-band fallback
    band = next(iter(bands.values()))
    p30 = float(np.nanpercentile(band, 30))
    return band.astype(np.float32) < p30


def _object_mask(bands: dict[str, np.ndarray], water: np.ndarray) -> np.ndarray:
    """Non-water high-contrast objects (ships, decks, structures, vehicles)."""
    red = bands.get("red")
    green = bands.get("green")
    blue = bands.get("blue")
    nir = bands.get("nir")
    if red is not None and green is not None and blue is not None:
        rgb = np.stack(
            [red.astype(np.float32), green.astype(np.float32), blue.astype(np.float32)],
            axis=-1,
        )
        for i in range(3):
            p2, p98 = np.percentile(rgb[:, :, i], [2, 98])
            rgb[:, :, i] = np.clip((rgb[:, :, i] - p2) / max(p98 - p2, 1e-6), 0, 1)
        gray = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]).astype(
            np.float32
        )
    elif nir is not None:
        gray = nir.astype(np.float32)
        p2, p98 = np.percentile(gray, [2, 98])
        gray = np.clip((gray - p2) / max(p98 - p2, 1e-6), 0, 1)
    else:
        band = next(iter(bands.values())).astype(np.float32)
        p2, p98 = np.percentile(band, [2, 98])
        gray = np.clip((band - p2) / max(p98 - p2, 1e-6), 0, 1)

    # Bright / high-contrast peaks are candidates even over water (ships, decks).
    # Only smooth dark water without local contrast is suppressed.
    if cv2 is None:
        ref = gray[~water] if np.any(~water) else gray
        thr = float(np.percentile(ref, 75)) if ref.size else 0.6
        bright = gray >= thr
        return bright | ((~water) & (gray >= thr * 0.85))

    g8 = (np.clip(gray, 0, 1) * 255).astype(np.uint8)
    blur = cv2.GaussianBlur(g8, (5, 5), 0)
    diff = cv2.absdiff(g8, blur)
    _, hot = cv2.threshold(diff, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    ref = g8[~water] if np.any(~water) else g8
    bright_thr = max(40, int(np.percentile(ref, 70)) if ref.size else 120)
    bright = g8 > bright_thr
    hot_b = hot > 0
    # Keep land contrast OR bright/hot anomalies on water (vessels, structures)
    mask = ((~water) & (hot_b | bright)) | (water & (hot_b | bright))
    # Drop featureless dark water
    dark_water = water & (g8 < 45) & (~hot_b) & (~bright)
    mask = mask & (~dark_water)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask_u8 = mask.astype(np.uint8) * 255
    mask_u8 = cv2.morphologyEx(mask_u8, cv2.MORPH_OPEN, kernel, iterations=1)
    mask_u8 = cv2.morphologyEx(mask_u8, cv2.MORPH_CLOSE, kernel, iterations=2)
    return mask_u8 > 0


def _contour_features(
    mask: np.ndarray,
    bounds: list[float],
    *,
    min_area_px: int = 25,
    max_results: int = 80,
) -> list[dict[str, Any]]:
    if cv2 is None:
        return []
    u8 = (mask.astype(np.uint8) * 255)
    contours, _ = cv2.findContours(u8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    h, w = mask.shape[:2]
    out: list[dict[str, Any]] = []
    for i, cnt in enumerate(contours):
        area = float(cv2.contourArea(cnt))
        if area < min_area_px:
            continue
        peri = float(cv2.arcLength(cnt, True)) or 1.0
        x, y, bw, bh = cv2.boundingRect(cnt)
        aspect = max(bw, bh) / max(min(bw, bh), 1)
        hu = cv2.HuMoments(cv2.moments(cnt)).flatten()
        # Log-scale Hu for stable compare
        hu_log = np.array(
            [-math.copysign(1.0, float(v)) * math.log10(abs(float(v)) + 1e-12) for v in hu],
            dtype=np.float64,
        )
        # Polygon in lon/lat
        approx = cv2.approxPolyDP(cnt, 0.01 * peri, True)
        if len(approx) < 3:
            approx = cnt
        ring = [
            _px_to_lonlat(float(p[0][0]), float(p[0][1]), bounds, w, h) for p in approx
        ]
        if ring[0] != ring[-1]:
            ring.append(ring[0])
        cx, cy = float(x + bw / 2), float(y + bh / 2)
        lonlat = _px_to_lonlat(cx, cy, bounds, w, h)
        out.append(
            {
                "contour": cnt,
                "area_px": area,
                "aspect": float(aspect),
                "hu_log": hu_log,
                "bbox_px": [int(x), int(y), int(bw), int(bh)],
                "centroid": lonlat,
                "polygon": ring,
                "index": i,
            }
        )
    out.sort(key=lambda d: d["area_px"], reverse=True)
    return out[:max_results]


def _hu_distance(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.linalg.norm(a - b))


def _run_nir_high_reflectance_detect(
    *,
    bands: dict[str, np.ndarray],
    used_bounds: list[float],
    aoi: dict[str, Any],
    collection: str | None,
    confidence_min: float,
    max_results: int,
) -> dict[str, Any]:
    """NIR-first generic detect: water/cloud ranges excluded → red-dot contacts."""
    from app.services.optical_ship_detection import (
        collection_is_optical_landsat_or_s2,
        detect_ships_optical_nir,
    )

    if "nir" not in bands:
        raise ShapeSearchError(
            "NIR band is required — turn Eye On for a Sentinel-2 or Landsat scene."
        )

    # Only pass recognized optical collections into the detector gate; otherwise
    # run NIR math without the Landsat/S2 hard fail (scaled reflectance path).
    coll_arg = (
        collection
        if collection and collection_is_optical_landsat_or_s2(collection)
        else None
    )

    # Ship detector confidence floor is ~0.08–0.28; map UI slider (0.15–0.80)
    # into that band so "high confidence" stays stricter.
    ship_conf = float(np.clip(0.08 + (confidence_min - 0.15) * 0.55, 0.08, 0.55))

    try:
        raw = detect_ships_optical_nir(
            bands,
            used_bounds,
            confidence_min=ship_conf,
            collection=coll_arg,
            aoi_polygon=aoi,
        )
    except Exception as exc:  # noqa: BLE001
        raise ShapeSearchError(str(exc) or "NIR object detection failed") from exc

    features_in = (raw.get("geojson") or {}).get("features") or []
    # Keep centroid points (red dots) + footprints; relabel as Object contacts
    features: list[dict[str, Any]] = []
    n_keep = 0
    for feat in features_in:
        props = dict(feat.get("properties") or {})
        role = props.get("geom_role")
        if role not in ("centroid", "footprint"):
            continue
        cid = int(props.get("contact_id") or 0)
        if cid <= 0:
            continue
        if cid > max_results:
            continue
        n_keep = max(n_keep, cid)
        label = f"Object {cid}"
        props.update(
            {
                "class": "high_nir_object",
                "label": label,
                "match_id": cid,
                "contact_id": cid,  # LightMap numbered red dots
                "mode": "generic_nir_high_reflectance",
                "cue": "nir_above_water_cloud_range",
                "band": "NIR",
            }
        )
        features.append(
            {
                "type": "Feature",
                "properties": props,
                "geometry": feat.get("geometry"),
            }
        )

    thr = None
    for f in features:
        if f["properties"].get("nir_threshold") is not None:
            thr = f["properties"]["nir_threshold"]
            break
    thr_s = f"{thr:.3f}" if isinstance(thr, (int, float)) else "~adaptive"
    formula = (
        f"Eye-On NIR · water NIR floor (~0.02–0.04) → adaptive thr {thr_s} · "
        f"exclude cloud sheets · high-NIR compact objects → red-dot contacts"
    )
    message = (
        f"{n_keep} high-NIR object(s) · red dots · water/cloud ranges excluded"
        if n_keep
        else "No high-NIR objects above water/cloud ranges — enlarge AOI or lower confidence"
    )
    return {
        "ok": True,
        "mode": "generic_nir_high_reflectance",
        "bounds": list(raw.get("bounds") or used_bounds),
        "geojson": {"type": "FeatureCollection", "features": features},
        "count": n_keep,
        "message": message,
        "formula": formula,
        "overlay": raw.get("overlay"),
        "collection": collection or "scene",
        "confidence_min": confidence_min,
        "map_presentation": "vector_geojson",
    }


def run_shape_search(
    *,
    scene_id: str,
    aoi: dict[str, Any] | None,
    bbox: list[float] | None = None,
    template_geojson: dict[str, Any] | None = None,
    confidence_min: float = 0.35,
    max_results: int = 40,
) -> dict[str, Any]:
    """Search AOI for template-similar shapes or NIR high-reflectance objects."""
    if not scene_id:
        raise ShapeSearchError("scene_id required — turn Eye On for a scene first")
    if not aoi or aoi.get("type") != "Polygon":
        raise ShapeSearchError(
            "Draw an AOI (Rect/Poly) over the cloud-free search area first"
        )

    bounds = _aoi_bbox(aoi, bbox)
    west, south, east, north = bounds
    if east <= west or north <= south:
        raise ShapeSearchError("invalid AOI bounds")

    from app.services.scene_imagery_service import SceneImageryService

    # Prefer NIR (+ SCL) immediately for Eye-On optical scenes; keep RGB for template mode.
    has_template = bool(template_geojson and (template_geojson.get("features") or []))
    band_names = (
        ("red", "green", "blue", "nir", "swir", "scl")
        if has_template
        else ("nir", "scl", "green", "red", "blue")
    )
    try:
        bands, used_bounds, _fp, layer = SceneImageryService().load_analysis_bands(
            scene_id,
            size=1280,
            bounds=bounds,
            band_names=band_names,
            max_edge=1536,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("shape search band load failed: {}", exc)
        bands, used_bounds, layer = {}, bounds, None

    if not bands:
        # Soft fallback: try NIR-only then RGB
        for names in (("nir", "scl"), ("nir",), ("red", "green", "blue")):
            try:
                bands, used_bounds, _fp, layer = SceneImageryService().load_analysis_bands(
                    scene_id,
                    size=768,
                    bounds=bounds,
                    band_names=names,
                    max_edge=1024,
                )
                if bands:
                    break
            except Exception as exc:  # noqa: BLE001
                logger.debug("shape search fallback bands {} failed: {}", names, exc)
    if not bands:
        raise ShapeSearchError("No analysis bands available for this scene")

    used_bounds = [float(x) for x in used_bounds]
    collection = str(
        (layer or {}).get("collection")
        or (layer or {}).get("source")
        or "scene"
    )

    # ---------- Generic: NIR-first high-reflectance red dots ----------
    if not has_template:
        if "nir" in bands:
            return _run_nir_high_reflectance_detect(
                bands=bands,
                used_bounds=used_bounds,
                aoi=aoi,
                collection=collection,
                confidence_min=confidence_min,
                max_results=max_results,
            )
        # Last resort without NIR: legacy contrast blobs (should be rare)
        logger.warning("shape search generic: NIR missing — falling back to RGB contrast")

    water = _water_mask(bands)
    objects = _object_mask(bands, water)

    # Clip object mask to AOI polygon in pixel space
    h, w = next(iter(bands.values())).shape[:2]
    if cv2 is not None and aoi.get("type") == "Polygon":
        ring = aoi["coordinates"][0]
        pts = np.array(
            [_lonlat_to_px(float(lon), float(lat), used_bounds, w, h) for lon, lat, *_ in ring],
            dtype=np.int32,
        )
        aoi_mask = np.zeros((h, w), dtype=np.uint8)
        cv2.fillPoly(aoi_mask, [pts], 1)
        objects = objects & (aoi_mask > 0)
        water = water & (aoi_mask > 0)

    candidates = _contour_features(
        objects, used_bounds, min_area_px=20, max_results=max(max_results * 3, 60)
    )

    mode = "generic_non_water"
    formula = (
        "NDWI/dark-water mask → non-water contrast blobs → contour demarcation"
    )
    scored: list[tuple[float, dict[str, Any]]] = []

    if has_template:
        mode = "template_shape_match"
        formula = (
            "KML/KMZ template → Hu-moment + aspect contour match inside AOI "
            "(non-water objects)"
        )
        tmpl_cnt = _template_contour_from_geojson(
            template_geojson, used_bounds, w, h
        )
        if tmpl_cnt is None or cv2 is None:
            raise ShapeSearchError(
                "Could not derive a usable outline from the uploaded KML/KMZ"
            )
        tmpl_area = float(cv2.contourArea(tmpl_cnt)) or 1.0
        tmpl_hu = cv2.HuMoments(cv2.moments(tmpl_cnt)).flatten()
        tmpl_hu_log = np.array(
            [
                -math.copysign(1.0, float(v)) * math.log10(abs(float(v)) + 1e-12)
                for v in tmpl_hu
            ],
            dtype=np.float64,
        )
        tx, ty, tbw, tbh = cv2.boundingRect(tmpl_cnt)
        tmpl_aspect = max(tbw, tbh) / max(min(tbw, tbh), 1)

        for cand in candidates:
            d_hu = _hu_distance(tmpl_hu_log, cand["hu_log"])
            # OpenCV matchShapes (lower is better)
            try:
                ms = float(cv2.matchShapes(tmpl_cnt, cand["contour"], cv2.CONTOURS_MATCH_I1, 0.0))
            except Exception:  # noqa: BLE001
                ms = d_hu
            aspect_pen = abs(math.log((cand["aspect"] + 1e-6) / (tmpl_aspect + 1e-6)))
            area_ratio = cand["area_px"] / tmpl_area
            # Prefer similar relative area (log space) — template may be elsewhere
            area_pen = abs(math.log(max(area_ratio, 1e-3)))
            # If template was normalized (far from AOI), down-weight absolute area
            if tmpl_area < 80:
                area_pen *= 0.25
            score_raw = ms * 2.0 + d_hu * 0.35 + aspect_pen * 0.5 + area_pen * 0.15
            # Convert distance → confidence in 0..1
            conf = float(1.0 / (1.0 + score_raw))
            if conf >= confidence_min:
                scored.append((conf, cand))
    else:
        # Generic RGB fallback only when NIR unavailable
        water_frac = float(water.mean()) if water.size else 0.0
        for cand in candidates:
            maritime_boost = 0.1 if water_frac > 0.45 else 0.0
            elong = min(cand["aspect"] / 8.0, 1.0) * 0.15
            size_term = min(cand["area_px"] / 2500.0, 1.0) * 0.55
            conf = float(min(0.95, 0.25 + size_term + elong + maritime_boost))
            if conf >= confidence_min:
                scored.append((conf, cand))

    scored.sort(key=lambda t: t[0], reverse=True)
    scored = scored[:max_results]

    features: list[dict[str, Any]] = []
    for idx, (conf, cand) in enumerate(scored, start=1):
        label = (
            f"Match {idx}" if mode == "template_shape_match" else f"Object {idx}"
        )
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "match_id": idx,
                    "contact_id": idx,
                    "label": label,
                    "confidence": round(conf, 3),
                    "mode": mode,
                    "area_px": int(cand["area_px"]),
                    "aspect": round(float(cand["aspect"]), 2),
                    "geom_role": "outline",
                },
                "geometry": {"type": "Polygon", "coordinates": [cand["polygon"]]},
            }
        )
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "match_id": idx,
                    "contact_id": idx,
                    "label": label,
                    "confidence": round(conf, 3),
                    "mode": mode,
                    "lon": cand["centroid"][0],
                    "lat": cand["centroid"][1],
                    "geom_role": "centroid",
                },
                "geometry": {
                    "type": "Point",
                    "coordinates": [cand["centroid"][0], cand["centroid"][1]],
                },
            }
        )

    n = len(scored)
    if mode == "template_shape_match":
        message = (
            f"{n} shape match(es) inside AOI · template contour similarity · {collection}"
            if n
            else "No similar shapes found in AOI — tighten AOI or adjust confidence"
        )
    else:
        message = (
            f"{n} non-water object(s) inside AOI · {collection}"
            if n
            else "No non-water objects found in AOI — try a larger cloud-free area"
        )

    return {
        "ok": True,
        "mode": mode,
        "bounds": used_bounds,
        "geojson": {"type": "FeatureCollection", "features": features},
        "count": n,
        "message": message,
        "formula": formula,
        "collection": collection,
        "confidence_min": confidence_min,
        "map_presentation": "vector_geojson",
    }
