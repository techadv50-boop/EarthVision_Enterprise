"""Shape / object search API for Host SDK plugins."""

from __future__ import annotations

from fastapi import APIRouter

from app.core.concurrency import run_sync_timeout
from app.core.deps import CurrentUser
from app.schemas.shape_search import (
    ShapeSearchRequest,
    ShapeSearchResponse,
    VectorImportRequest,
    VectorImportResponse,
)
from app.services.shape_search_service import (
    ShapeSearchError,
    parse_vector_base64,
    run_shape_search,
)

router = APIRouter(prefix="/shape-search", tags=["Shape Search"])


@router.post("/import-vector", response_model=VectorImportResponse)
async def import_vector(
    data: VectorImportRequest, user: CurrentUser
) -> VectorImportResponse:
    _ = user
    try:
        hint = data.format or data.filename.rsplit(".", 1)[-1]
        fc = parse_vector_base64(content_base64=data.content_base64, format_hint=hint)
        n = len(fc.get("features") or [])
        return VectorImportResponse(
            ok=True,
            geojson=fc,
            feature_count=n,
            format=str(hint).lower(),
            message=f"Imported {n} feature(s) from {data.filename}",
        )
    except ShapeSearchError as exc:
        from fastapi import HTTPException

        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/run", response_model=ShapeSearchResponse)
async def run_search(
    data: ShapeSearchRequest, user: CurrentUser
) -> ShapeSearchResponse:
    _ = user

    def _run() -> ShapeSearchResponse:
        template = data.template_geojson
        if template is None and data.template_base64:
            hint = data.template_format or (
                (data.template_filename or "upload.kml").rsplit(".", 1)[-1]
            )
            template = parse_vector_base64(
                content_base64=data.template_base64, format_hint=hint
            )
        try:
            result = run_shape_search(
                scene_id=data.scene_id,
                aoi=data.aoi,
                bbox=data.bbox,
                template_geojson=template,
                confidence_min=data.confidence_min,
                max_results=data.max_results,
            )
        except ShapeSearchError as exc:
            from fastapi import HTTPException

            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return ShapeSearchResponse(
            ok=True,
            mode=str(result["mode"]),
            bounds=[float(x) for x in result["bounds"]],
            geojson=result["geojson"],
            count=int(result["count"]),
            message=str(result["message"]),
            formula=str(result["formula"]),
            collection=result.get("collection"),
            confidence_min=float(result.get("confidence_min") or data.confidence_min),
            map_presentation="vector_geojson",
            layer_id="shape-search-result",
        )

    return await run_sync_timeout(_run, timeout_s=90.0, label="ShapeSearch")
