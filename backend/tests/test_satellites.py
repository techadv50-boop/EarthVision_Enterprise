"""SatPass satellite / TLE lookup tests."""

from unittest.mock import AsyncMock, patch

import pytest

from app.routers.satellites import _is_placeholder_name, _norad_from_line1, _parse_tle_text
from app.services.tle import canonicalize_line1, canonicalize_line2

CARTOSAT_2A_L1 = "1 32783U 08021A   26253.95111561  .00000270  00000+0  42947-4 0  9999"
CARTOSAT_2A_L2 = "2 32783  97.7565 299.7008 0011387 185.6591 174.4494 14.79323197991484"


def test_norad_from_line1():
    assert _norad_from_line1(CARTOSAT_2A_L1) == 32783


def test_placeholder_names():
    assert _is_placeholder_name("Custom satellite")
    assert _is_placeholder_name("custom sat")
    assert _is_placeholder_name("NORAD 32783")
    assert not _is_placeholder_name("CARTOSAT-2A")


def test_parse_tle_text_uses_name_line():
    text = f"CARTOSAT-2A\n{CARTOSAT_2A_L1}\n{CARTOSAT_2A_L2}\n"
    results = _parse_tle_text(text)
    assert len(results) == 1
    assert results[0].name == "CARTOSAT-2A"
    assert results[0].norad_id == 32783


@pytest.mark.asyncio
async def test_add_placeholder_name_resolves_from_celestrak(client, auth_headers):
    with patch(
        "app.routers.satellites._celestrak_name_for_norad",
        new_callable=AsyncMock,
        return_value="CARTOSAT-2A",
    ) as lookup:
        resp = await client.post(
            "/api/v1/satellites",
            headers=auth_headers,
            json={
                "name": "Custom satellite",
                "line1": CARTOSAT_2A_L1,
                "line2": CARTOSAT_2A_L2,
            },
        )
    assert resp.status_code == 201, resp.text
    assert resp.json()["name"] == "CARTOSAT-2A"
    assert resp.json()["norad_id"] == 32783
    lookup.assert_awaited_once_with(32783)


@pytest.mark.asyncio
async def test_add_keeps_explicit_catalog_name(client, auth_headers):
    with patch(
        "app.routers.satellites._celestrak_name_for_norad",
        new_callable=AsyncMock,
        return_value="SHOULD-NOT-USE",
    ) as lookup:
        resp = await client.post(
            "/api/v1/satellites",
            headers=auth_headers,
            json={
                "name": "CARTOSAT-2A",
                "line1": CARTOSAT_2A_L1,
                "line2": CARTOSAT_2A_L2,
            },
        )
    assert resp.status_code == 201, resp.text
    assert resp.json()["name"] == "CARTOSAT-2A"
    lookup.assert_not_awaited()


def test_canonicalize_collapsed_tle_line1():
    collapsed = "1 65053U 25163A   26253.27481087 .00000097  00000-0  42427-4 0  9990"
    out = canonicalize_line1(collapsed)
    assert len(out) == 69
    assert out[18:32] == "26253.27481087"


def test_canonicalize_collapsed_risat_line1():
    collapsed = "1 46905U 20081A 26250.02052541 .00000101 00000-0 13953-4 0 9996"
    out = canonicalize_line1(collapsed)
    assert len(out) == 69
    assert out[18:20] == "26"
    assert out[20:32].startswith("250.")


def test_old_tle_is_not_fresh():
    from datetime import datetime, timezone

    from app.routers.satellites import _tle_is_fresh

    now = datetime(2026, 12, 15, 12, tzinfo=timezone.utc)
    assert not _tle_is_fresh(CARTOSAT_2A_L1, now)
    fresh = CARTOSAT_2A_L1[:20] + "349.00000000" + CARTOSAT_2A_L1[32:]
    assert _tle_is_fresh(fresh, now)


@pytest.mark.asyncio
async def test_refresh_replaces_a_stale_tle(client, auth_headers):
    from app.schemas.satellite import TleResult

    added = await client.post(
        "/api/v1/satellites",
        headers=auth_headers,
        json={"name": "CARTOSAT-2A", "line1": CARTOSAT_2A_L1, "line2": CARTOSAT_2A_L2},
    )
    assert added.status_code == 201, added.text
    newer = TleResult(
        name="CARTOSAT-2A",
        norad_id=32783,
        line1=CARTOSAT_2A_L1[:20] + "349.00000000" + CARTOSAT_2A_L1[32:],
        line2=CARTOSAT_2A_L2,
    )
    with patch("app.routers.satellites._fetch_current_tle", new_callable=AsyncMock, return_value=newer):
        resp = await client.post("/api/v1/satellites/refresh", headers=auth_headers)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body[0]["tle_line1"][18:32] == "26349.00000000"


def test_canonicalize_keeps_aligned_line():
    assert canonicalize_line1(CARTOSAT_2A_L1) == CARTOSAT_2A_L1
    assert canonicalize_line2(CARTOSAT_2A_L2) == CARTOSAT_2A_L2
