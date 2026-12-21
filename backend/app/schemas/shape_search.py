"""Shape / object search schemas (Host SDK 1.6)."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class VectorImportRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=240)
    content_base64: str = Field(..., min_length=8)
    format: str | None = Field(
        default=None,
        description="kml | kmz | geojson (optional; sniffed when omitted)",
    )


class VectorImportResponse(BaseModel):
    ok: bool = True
    geojson: dict[str, Any]
    feature_count: int
    format: str
    message: str


class ShapeSearchRequest(BaseModel):
    scene_id: str = Field(..., min_length=1)
    aoi: dict[str, Any] = Field(..., description="GeoJSON Polygon geometry")
    bbox: list[float] | None = Field(
        default=None, description="Optional [west,south,east,north]"
    )
    template_geojson: dict[str, Any] | None = Field(
        default=None,
        description="Optional FeatureCollection from KML/KMZ import",
    )
    template_base64: str | None = None
    template_format: str | None = None
    template_filename: str | None = None
    confidence_min: float = Field(default=0.35, ge=0.05, le=0.95)
    max_results: int = Field(default=40, ge=1, le=200)


class ShapeSearchResponse(BaseModel):
    ok: bool = True
    mode: str
    bounds: list[float]
    geojson: dict[str, Any]
    count: int
    message: str
    formula: str
    collection: str | None = None
    confidence_min: float = 0.35
    map_presentation: str = "vector_geojson"
    layer_id: str | None = None
