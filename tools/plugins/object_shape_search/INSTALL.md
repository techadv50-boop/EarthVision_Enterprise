# Object / Shape Search 1.0.0

**Plugin id:** `object_shape_search`  
**Host SDK:** `>=1.6.0,<2`  
**Map presentation:** `vector_geojson`  
**Publisher:** `sateye-optical-indices`

## What it does

1. User selects an **AOI** on any Eye-On scene (cloud-free search window).
2. Optional: upload a **KML/KMZ** outline of the target (e.g. aircraft carrier).
3. **Search**
   - With template → find similar shapes inside the AOI and demarcate matches.
   - Without template → find all **non-water** objects inside the AOI and demarcate them.

Host Shell owns Leaflet (`vector_geojson`). The plugin never imports Leaflet.

## Install

1. Deploy Host with **SDK 1.6.0** (shape-search branch).
2. Ensure production publishers allowlist includes `sateye-optical-indices`
   (`tools/publishers/approved_publishers.optical_indices.json` → volume
   `/data/tool_packs/publishers/approved_publishers.json`).
3. Admin → Plugins → Upload  
   `tools/plugins/object_shape_search/releases/object_shape_search-1.0.0.zip`
4. Activate under Tool Tree → right analysis panel.

Digest: `sha256:5fce02f9d4cc34b4ff173aa706634ef21140de33c3133d002b9b32e7acbda448`
