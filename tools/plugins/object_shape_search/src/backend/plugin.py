"""Object / Shape Search — static synthetic metadata only.

Heavy lifting (band load, NDWI water mask, contour match) runs in the Host
Shell via ``host.runShapeSearch``. This module must not open sockets or touch
Leaflet.
"""

from __future__ import annotations

from typing import Any

PACK_VERSION = "1.1.1"
PLUGIN_ID = "object_shape_search"


def render(context: dict[str, Any] | None = None) -> dict[str, Any]:
    ctx = context or {}
    return {
        "plugin_id": PLUGIN_ID,
        "version": PACK_VERSION,
        "optical_only": False,
        "map_presentation": "vector_geojson",
        "modes": ["template_shape_match", "generic_non_water"],
        "host_methods": [
            "host.requestAoiDraw",
            "host.getAoiGeometry",
            "host.importVector",
            "host.runShapeSearch",
            "host.clearMapLayer",
        ],
        "scene_hint": ctx.get("family") or ctx.get("collection") or "any",
        "message": (
            "Choose draw area from dropdown first; Apply / Execute unlocks when AOI exists. "
            "Optional KML/KMZ template. Host presents vector demarcations."
        ),
    }
