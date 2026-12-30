"""Account drawings for SatPass.

Event areas and saved layers belong to the signed-in account.
A new account starts with an empty dashboard.
The earlier shared lists are copied once onto the oldest admin account.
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


def event_key(user_id: int) -> str:
    return f"e:{user_id}"


def layer_key(user_id: int) -> str:
    return f"l:{user_id}"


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


async def legacy_owner_id(db: AsyncSession) -> int | None:
    """The oldest admin keeps the drawings and satellites saved before accounts were separate."""
    return await db.scalar(select(User.id).where(User.is_superuser.is_(True)).order_by(User.id).limit(1))


async def _legacy_layers(db: AsyncSession) -> list[dict[str, Any]]:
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
    return _merge_layers(legacy)


async def _account_list(
    db: AsyncSession,
    user: User,
    personal_key: str,
    legacy_loader,
    model: type[BaseModel],
) -> list[dict[str, Any]]:
    if await db.get(SharedDrawing, personal_key) is not None:
        return _kept(await _read(db, personal_key), model)
    owner = await legacy_owner_id(db)
    if owner != user.id:
        return []
    legacy = await legacy_loader(db)
    if not legacy:
        return []
    await _write(db, personal_key, [model.model_validate(item) for item in legacy])
    return legacy


@router.get("/event-areas", response_model=list[EventArea])
async def list_event_areas(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    async def load_legacy(session: AsyncSession) -> list[dict[str, Any]]:
        return _kept(await _read(session, EVENT_AREAS), EventArea)

    return await _account_list(db, user, event_key(user.id), load_legacy, EventArea)


@router.put("/event-areas", response_model=list[EventArea])
async def replace_event_areas(
    items: list[EventArea],
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    async def load_legacy(session: AsyncSession) -> list[dict[str, Any]]:
        return _kept(await _read(session, EVENT_AREAS), EventArea)

    await _account_list(db, user, event_key(user.id), load_legacy, EventArea)
    return await _write(db, event_key(user.id), items)


@router.get("/saved-layers", response_model=list[SavedLayer])
async def list_saved_layers(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _account_list(db, user, layer_key(user.id), _legacy_layers, SavedLayer)


@router.put("/saved-layers", response_model=list[SavedLayer])
async def replace_saved_layers(
    items: list[SavedLayer],
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    await _account_list(db, user, layer_key(user.id), _legacy_layers, SavedLayer)
    return await _write(db, layer_key(user.id), items)
