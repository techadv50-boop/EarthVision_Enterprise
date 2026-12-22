# Object / Shape Search 1.1.0

**Plugin id:** `object_shape_search`  
**Host SDK:** `>=1.6.0,<2`  
**Map presentation:** `vector_geojson`  
**Publisher:** `sateye-optical-indices`

## What it does

1. User selects an **AOI** on any Eye-On scene (cloud-free search window).
2. Optional: upload a **KML/KMZ** outline of the target (e.g. aircraft carrier).
3. **Apply / Execute**
   - With template → find similar shapes inside the AOI and demarcate matches.
   - Without template → find all **non-water** objects inside the AOI and demarcate them.

Host Shell owns Leaflet (`vector_geojson`). The plugin never imports Leaflet.

Host also shows a native **Object / Shape Search** panel (AOI / KML / Apply) above
the Tools list when this tool is checked — use that if the sandboxed iframe is
scrolled out of view.

## Install

1. Deploy Host with **SDK 1.6.0** (shape-search branch + apply-ui fix).
2. Ensure production publishers allowlist includes `sateye-optical-indices`
   (`tools/publishers/approved_publishers.optical_indices.json` → volume
   `/data/tool_packs/publishers/approved_publishers.json`).
3. Admin → Tool Tree → Upload Tool Plugin  
   `tools/plugins/object_shape_search/releases/object_shape_search-1.1.0.zip`
4. Place under Image Processing (or Detection) → slot `right_analysis_panel` → Activate.
5. Soft-refresh the workspace. Check the tool — the Host panel appears **above**
   the tool list with **Select AOI**, **Upload KML / KMZ**, and **Apply / Execute**.

Digest (1.1.0): `sha256:2fac2d9781a8a9dc528f57ce080f7eeb2c0c42b8ddc4967b0226a0620f80ab69`

