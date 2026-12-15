"""Shared Predict drawings.

Event areas and saved layers are each one list for the whole deployment.
An uploaded KML or a drawn shape stored here is available on every system.
Predict does not read event areas when it computes passes.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_current_user
from app.database.session import get_db
from app.models.shared_drawing import SharedDrawing
from app.models.user import User

router = APIRouter(prefix="/satpass/shared", tags=["SatPass shared drawings"])

EVENT_AREAS = "event-areas"
GLOBAL_LAYERS = "saved-layers"
MAX_ITEMS = 200


class EventArea(BaseModel):
    id: str = Field(min_length=1, max_length=180)
    name: str = Field(default="", max_length=500)
    color: str = Field(min_length=1, max_length=32)
    weight: int = Field(ge=1, le=20)
    fixed: bool = True
    hollow: bool = False
    geometry: dict[str, Any]

    @field_validator("geometry")
    @classmethod
    def polygon_only(cls, value: dict[str, Any]) -> dict[str, Any]:
        if value.get("type") != "Polygon" or not isinstance(value.get("coordinates"), list):
            raise ValueError("An event area must be a polygon.")
        return value


class SavedLayer(BaseModel):
    id: str = Field(min_length=1, max_length=180)
    name: str = Field(min_length=1, max_length=500)
    visible: bool = True
    compute: bool = True
    target: dict[str, Any]

    @field_validator("target")
    @classmethod
    def target_geometry(cls, value: dict[str, Any]) -> dict[str, Any]:
        geometry = value.get("geometry")
        if not isinstance(geometry, dict) or not geometry.get("type"):
            raise ValueError("A saved layer needs a geometry.")
        if not isinstance(value.get("name"), str) or not value["name"].strip():
            raise ValueError("A saved layer needs a name.")
        return value


async def _read(db: AsyncSession, key: str) -> list[Any]:
    row = await db.get(SharedDrawing, key)
    if not row or not row.payload:
        return []
    try:
        parsed = json.loads(row.payload)
    except json.JSONDecodeError:
        return []
    return parsed if isinstance(parsed, list) else []


def _kept(raw: list[Any], model: type[BaseModel]) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for item in raw:
        try:
            kept.append(model.model_validate(item).model_dump())
        except Exception:
            continue
    return kept


async def _write(db: AsyncSession, key: str, items: list[BaseModel]) -> list[dict[str, Any]]:
    if len(items) > MAX_ITEMS:
        raise HTTPException(status_code=400, detail=f"At most {MAX_ITEMS} drawings can be saved.")
    payload = [item.model_dump() for item in items]
    encoded = json.dumps(payload)
    if len(encoded) > 1_500_000:
        raise HTTPException(status_code=400, detail="That drawing list is too large to store.")
    row = await db.get(SharedDrawing, key)
    now = datetime.now(timezone.utc)
    if row is None:
        db.add(SharedDrawing(key=key, payload=encoded, updated_at=now))
    else:
        row.payload = encoded
        row.updated_at = now
    await db.flush()
    return payload


@router.get("/event-areas", response_model=list[EventArea])
async def list_event_areas(
    _user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return _kept(await _read(db, EVENT_AREAS), EventArea)


@router.put("/event-areas", response_model=list[EventArea])
async def replace_event_areas(
    items: list[EventArea],
    _user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _write(db, EVENT_AREAS, items)


def _merge_layers(*groups: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One row per id. A later copy of the same id replaces the earlier one."""
    order: list[str] = []
    by_id: dict[str, dict[str, Any]] = {}
    for group in groups:
        for item in group:
            item_id = str(item.get("id") or "")
            if not item_id:
                continue
            if item_id not in by_id:
                order.append(item_id)
            by_id[item_id] = item
    return [by_id[item_id] for item_id in order]


async def _load_global_layers(db: AsyncSession) -> list[dict[str, Any]]:
    """The shared store. The first read also gathers shapes saved under one account."""
    if await db.get(SharedDrawing, GLOBAL_LAYERS) is not None:
        return _kept(await _read(db, GLOBAL_LAYERS), SavedLayer)
    legacy: list[dict[str, Any]] = []
    rows = (await db.scalars(select(SharedDrawing).where(SharedDrawing.key.like("layers-%")))).all()
    for row in rows:
        try:
            parsed = json.loads(row.payload or "[]")
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, list):
            legacy.extend(_kept(parsed, SavedLayer))
    merged = _merge_layers(legacy)
    await _write(db, GLOBAL_LAYERS, [SavedLayer.model_validate(item) for item in merged])
    return merged


@router.get("/saved-layers", response_model=list[SavedLayer])
async def list_saved_layers(
    _user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _load_global_layers(db)


@router.put("/saved-layers", response_model=list[SavedLayer])
async def replace_saved_layers(
    items: list[SavedLayer],
    _user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _write(db, GLOBAL_LAYERS, items)
