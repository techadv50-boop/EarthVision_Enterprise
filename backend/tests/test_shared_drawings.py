"""Event areas and saved layers belong to the signed-in account."""

from __future__ import annotations

import json

import pytest
from httpx import AsyncClient

from app.database.session import AsyncSessionLocal
from app.models.shared_drawing import SharedDrawing


POLYGON = {
    "type": "Polygon",
    "coordinates": [[[67.0, 24.8], [67.2, 24.8], [67.2, 25.0], [67.0, 25.0], [67.0, 24.8]]],
}

EVENT = {
    "id": "note-1",
    "name": "Watch box",
    "color": "#f87171",
    "weight": 2,
    "fixed": True,
    "geometry": POLYGON,
}

LAYER = {
    "id": "saved-Karachi",
    "name": "Karachi",
    "visible": True,
    "compute": False,
    "target": {
        "kind": "area",
        "name": "Karachi",
        "lat": 24.9,
        "lon": 67.1,
        "geometry": POLYGON,
    },
}


@pytest.mark.asyncio
async def test_shared_drawings_require_login(client: AsyncClient):
    listed = await client.get("/api/v1/satpass/shared/event-areas")
    assert listed.status_code == 401


@pytest.fixture
async def admin_headers(client: AsyncClient) -> dict[str, str]:
    resp = await client.post(
        "/api/v1/auth/login",
        json={"username": "admin", "password": "Admin@123456"},
    )
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


@pytest.mark.asyncio
async def test_event_areas_and_saved_layers_stay_on_the_account(
    client: AsyncClient, auth_headers, admin_headers
):
    empty = await client.get("/api/v1/satpass/shared/event-areas", headers=auth_headers)
    assert empty.status_code == 200
    assert empty.json() == []

    saved = await client.put("/api/v1/satpass/shared/event-areas", headers=auth_headers, json=[EVENT])
    assert saved.status_code == 200, saved.text
    assert saved.json()[0]["name"] == "Watch box"

    seen = await client.get("/api/v1/satpass/shared/event-areas", headers=admin_headers)
    assert seen.status_code == 200
    assert "note-1" not in [row["id"] for row in seen.json()]

    layers = await client.put("/api/v1/satpass/shared/saved-layers", headers=admin_headers, json=[LAYER])
    assert layers.status_code == 200, layers.text
    other = await client.get("/api/v1/satpass/shared/saved-layers", headers=auth_headers)
    assert "saved-Karachi" not in [row["id"] for row in other.json()]

    wiped = await client.put("/api/v1/satpass/shared/saved-layers", headers=auth_headers, json=[])
    assert wiped.json() == []
    still = await client.get("/api/v1/satpass/shared/saved-layers", headers=admin_headers)
    assert "Karachi" in [row["name"] for row in still.json()]

    own = await client.get("/api/v1/satpass/shared/event-areas", headers=auth_headers)
    assert own.json()[0]["id"] == "note-1"


@pytest.mark.asyncio
async def test_legacy_shared_drawings_move_to_the_admin_and_not_to_a_new_account(
    client: AsyncClient, auth_headers, admin_headers
):
    legacy_event = {**EVENT, "id": "legacy-note", "name": "Legacy box"}
    legacy_layer = {**LAYER, "id": "saved-Legacy", "name": "Legacy"}
    async with AsyncSessionLocal() as session:
        for key in ("e:1", "l:1", "event-areas", "saved-layers"):
            row = await session.get(SharedDrawing, key)
            if row is not None:
                await session.delete(row)
        await session.flush()
        session.add(SharedDrawing(key="event-areas", payload=json.dumps([legacy_event])))
        session.add(SharedDrawing(key="saved-layers", payload=json.dumps([legacy_layer])))
        await session.commit()

    fresh = await client.get("/api/v1/satpass/shared/event-areas", headers=auth_headers)
    assert fresh.status_code == 200
    assert "legacy-note" not in [row["id"] for row in fresh.json()]
    fresh_layers = await client.get("/api/v1/satpass/shared/saved-layers", headers=auth_headers)
    assert "saved-Legacy" not in [row["id"] for row in fresh_layers.json()]

    admin_events = await client.get("/api/v1/satpass/shared/event-areas", headers=admin_headers)
    assert "legacy-note" in [row["id"] for row in admin_events.json()]
    admin_layers = await client.get("/api/v1/satpass/shared/saved-layers", headers=admin_headers)
    assert "Legacy" in [row["name"] for row in admin_layers.json()]

    still_fresh = await client.get("/api/v1/satpass/shared/event-areas", headers=auth_headers)
    assert "legacy-note" not in [row["id"] for row in still_fresh.json()]


def test_saved_layers_from_separate_accounts_combine_by_id():
    from app.routers.shared_drawings import _merge_layers

    second = {**LAYER, "id": "saved-Lahore", "name": "Lahore"}
    merged = _merge_layers([LAYER], [second, {**LAYER, "compute": True}])
    assert [item["id"] for item in merged] == ["saved-Karachi", "saved-Lahore"]
    assert merged[0]["compute"] is True


def test_a_long_layer_name_survives_and_a_bad_row_does_not_blank_the_list():
    from app.routers.shared_drawings import EventArea, SavedLayer, _kept

    long_name = "North Arabian Sea watch box for the morning pass"
    good = {
        **LAYER,
        "name": long_name,
        "target": {**LAYER["target"], "name": long_name, "hollow": True},
    }
    old = {"id": "old-layer", "name": "Old layer", "target": LAYER["target"]}
    kept = _kept([good, {"id": "broken"}, old], SavedLayer)
    assert [item["name"] for item in kept] == [long_name, "Old layer"]
    assert kept[0]["target"]["hollow"] is True
    assert kept[1]["visible"] is True
    assert kept[1]["compute"] is True

    event = _kept([{**EVENT, "name": "A" * 400, "hollow": True}, {"id": "x"}], EventArea)
    assert event[0]["hollow"] is True
    assert len(event[0]["name"]) == 400
    assert len(event) == 1


@pytest.mark.asyncio
async def test_shared_drawings_reject_a_bad_shape(client: AsyncClient, auth_headers):
    line = {**EVENT, "geometry": {"type": "LineString", "coordinates": [[67, 24], [68, 25]]}}
    rejected = await client.put("/api/v1/satpass/shared/event-areas", headers=auth_headers, json=[line])
    assert rejected.status_code == 422

    nameless = {**LAYER, "target": {"kind": "area", "name": "", "geometry": POLYGON}}
    rejected_layer = await client.put(
        "/api/v1/satpass/shared/saved-layers", headers=auth_headers, json=[nameless]
    )
    assert rejected_layer.status_code == 422
