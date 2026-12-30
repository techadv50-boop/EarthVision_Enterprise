# Object / Shape Search Plugin

**Host SDK:** `1.6.0`  
**Plugin id:** `object_shape_search`  
**Presentation:** `vector_geojson` (Host-owned outlines; scene tiles stay visible)

## Workflow

1. Turn **Eye On** for any scene (Landsat, Sentinel-2, or other mapped imagery).
2. In the plugin panel: **Select AOI** over the cloud-free search area.
3. Optional: **Upload KML/KMZ** of the target outline.
4. **Search in AOI**
   - Template present → contour Hu-moment / aspect similarity match.
   - No template → **NIR-first** high-reflectance detect (`detect_ships_optical_nir`):
     water stays in a low NIR range, cloud sheets are excluded, other high-NIR
     objects get **red-dot** centroids (`contact_id`) on the Host map.

## Host SDK 1.6 methods

| Method | Permission | Role |
|--------|------------|------|
| `host.requestAoiDraw` | `host.sdk.request_aoi` | Switch map tool to Rect/Poly AOI |
| `host.getAoiGeometry` | `host.sdk.read_aoi` | Full AOI Feature + bbox |
| `host.importVector` | `host.sdk.import_vector` | Parse KML/KMZ/GeoJSON |
| `host.runShapeSearch` | `host.sdk.run_shape_search` | Host compute + present vectors |
| `host.clearMapLayer` | `host.sdk.clear_map_layer` | Clear demarcations |

## Backend

- `POST /api/v1/shape-search/import-vector`
- `POST /api/v1/shape-search/run`
- Service: `backend/app/services/shape_search_service.py`

## Limits

- Best on optical RGB/NIR scenes; non-optical uses best-effort single-band heuristics.
- Template matching is classical contour similarity (not a trained detector).
- Keep AOIs modest for faster band loads.
