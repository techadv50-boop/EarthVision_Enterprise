"""SatPass satellite / TLE routes.

Public endpoints (no auth) to store TLE sets and to look them up from
Celestrak by name or NORAD catalog number, so users never have to hand-type
a TLE. Orbit propagation itself is done client-side (SGP4 in the browser).
"""

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Annotated, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.dependencies import get_current_user
from app.database.session import get_db
from app.models.satellite import Satellite
from app.models.user import User
from app.routers.shared_drawings import legacy_owner_id
from app.schemas.satellite import SatelliteCreate, SatelliteResponse, TleResult

router = APIRouter(prefix="/satellites", tags=["SatPass"])

CELESTRAK_GP_URL = "https://celestrak.org/NORAD/elements/gp.php"
TLE_FRESH = timedelta(hours=12)
CELESTRAK_TIMEOUT = 8.0
TLE_CACHE_S = 6 * 60 * 60

# NORAD id -> (stored at unix seconds, TLE). A Compute click must not wait on Celestrak again.
_tle_cache: dict[int, tuple[float, TleResult]] = {}

_PLACEHOLDER_NAMES = {
    "custom satellite",
    "custom sat",
    "customsat",
    "custom",
    "unnamed",
    "unknown",
}


def _norad_from_line1(line1: str) -> Optional[int]:
    """Satellite catalog number lives in columns 3-7 of TLE line 1."""
    try:
        return int(line1[2:7])
    except (ValueError, IndexError):
        return None


def _is_placeholder_name(name: str) -> bool:
    n = (name or "").strip().lower()
    if not n:
        return True
    if n.startswith("norad "):
        return True
    return n in _PLACEHOLDER_NAMES


async def _celestrak_name_for_norad(norad: int) -> Optional[str]:
    """Return the catalog object name for a NORAD id, or None if lookup fails."""
    try:
        async with httpx.AsyncClient(timeout=CELESTRAK_TIMEOUT, follow_redirects=True) as client:
            resp = await client.get(
                CELESTRAK_GP_URL,
                params={"FORMAT": "TLE", "CATNR": str(norad)},
            )
            resp.raise_for_status()
            text = resp.text
    except httpx.HTTPError:
        return None
    if "No GP data found" in text or not text.strip():
        return None
    results = _parse_tle_text(text)
    if not results:
        return None
    name = results[0].name.strip()
    if _is_placeholder_name(name):
        return None
    return name


def _tle_epoch_utc(line1: str) -> Optional[datetime]:
    """Epoch stored in columns 19-32 of TLE line 1."""
    try:
        year = int(line1[18:20])
        day = float(line1[20:32])
    except (ValueError, IndexError):
        return None
    year += 2000 if year < 57 else 1900
    return datetime(year, 1, 1, tzinfo=timezone.utc) + timedelta(days=day - 1)


def _tle_is_fresh(line1: str, now: datetime) -> bool:
    epoch = _tle_epoch_utc(line1)
    if epoch is None:
        return False
    return abs(now - epoch) < TLE_FRESH


def _cached_tle(norad: int) -> Optional[TleResult]:
    hit = _tle_cache.get(norad)
    if hit is None:
        return None
    stored_at, result = hit
    if datetime.now(timezone.utc).timestamp() - stored_at > TLE_CACHE_S:
        _tle_cache.pop(norad, None)
        return None
    return result


def _store_tle(result: TleResult) -> None:
    if result.norad_id is None:
        return
    _tle_cache[result.norad_id] = (datetime.now(timezone.utc).timestamp(), result)


def clear_tle_cache() -> None:
    _tle_cache.clear()


def _parse_tle_text(text: str) -> list[TleResult]:
    lines = [ln.rstrip() for ln in text.splitlines() if ln.strip()]
    results: list[TleResult] = []
    i = 0
    while i < len(lines):
        # A well-formed record is: name, "1 ...", "2 ...".
        if lines[i].startswith("1 ") and i + 1 < len(lines) and lines[i + 1].startswith("2 "):
            # No name line present.
            line1, line2 = lines[i], lines[i + 1]
            results.append(
                TleResult(name=f"NORAD {_norad_from_line1(line1)}", norad_id=_norad_from_line1(line1), line1=line1, line2=line2)
            )
            i += 2
            continue
        if i + 2 < len(lines) and lines[i + 1].startswith("1 ") and lines[i + 2].startswith("2 "):
            name, line1, line2 = lines[i].strip(), lines[i + 1], lines[i + 2]
            results.append(
                TleResult(name=name, norad_id=_norad_from_line1(line1), line1=line1, line2=line2)
            )
            i += 3
            continue
        i += 1
    return results


@router.get("/fetch", response_model=list[TleResult])
async def fetch_tle(
    _user: Annotated[User, Depends(get_current_user)],
    q: str = Query(min_length=1, description="Satellite name or NORAD catalog number"),
):
    """Look up current TLE(s) from Celestrak by NORAD id (digits) or name."""
    query = q.strip()
    params = {"FORMAT": "TLE"}
    if query.isdigit():
        cached = _cached_tle(int(query))
        if cached is not None:
            return [cached]
        params["CATNR"] = query
    else:
        params["NAME"] = query

    try:
        async with httpx.AsyncClient(timeout=CELESTRAK_TIMEOUT, follow_redirects=True) as client:
            resp = await client.get(CELESTRAK_GP_URL, params=params)
            resp.raise_for_status()
            text = resp.text
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Celestrak lookup failed: {exc}") from exc

    if "No GP data found" in text or not text.strip():
        raise HTTPException(status_code=404, detail=f"No satellite found for '{query}'.")

    results = _parse_tle_text(text)
    if not results:
        raise HTTPException(status_code=404, detail=f"No usable TLE found for '{query}'.")
    for item in results:
        _store_tle(item)
    return results


async def _fetch_current_tle(client: httpx.AsyncClient, norad: int) -> Optional[TleResult]:
    cached = _cached_tle(norad)
    if cached is not None:
        return cached
    try:
        resp = await client.get(CELESTRAK_GP_URL, params={"FORMAT": "TLE", "CATNR": str(norad)})
        resp.raise_for_status()
    except httpx.HTTPError:
        return None
    text = resp.text
    if (
        "No GP data found" in text
        or "has not updated since your last successful" in text
        or not text.strip()
    ):
        return None
    results = _parse_tle_text(text)
    for item in results:
        if item.norad_id == norad:
            _store_tle(item)
            return item
    if results:
        _store_tle(results[0])
        return results[0]
    return None


async def _claim_unowned_satellites(db: AsyncSession, user: User) -> None:
    """Satellites saved before accounts were separate stay with the oldest admin."""
    owner = await legacy_owner_id(db)
    if owner != user.id:
        return
    rows = list((await db.scalars(select(Satellite).where(Satellite.user_id.is_(None)))).all())
    for row in rows:
        row.user_id = user.id
    if rows:
        await db.flush()


async def _own_satellites(db: AsyncSession, user: User) -> list[Satellite]:
    await _claim_unowned_satellites(db, user)
    rows = await db.execute(
        select(Satellite).where(Satellite.user_id == user.id).order_by(Satellite.created_at)
    )
    return list(rows.scalars().all())


@router.post("/refresh", response_model=list[SatelliteResponse])
async def refresh_satellites(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """Replace this account's TLEs older than 12 hours with the current Celestrak set."""
    rows = await _own_satellites(db, user)
    now = datetime.now(timezone.utc)
    groups: dict[int, list[Satellite]] = {}
    for row in rows:
        norad = row.norad_id or _norad_from_line1(row.tle_line1)
        if norad is None or _tle_is_fresh(row.tle_line1, now):
            continue
        groups.setdefault(norad, []).append(row)
    if not groups:
        return rows

    sem = asyncio.Semaphore(4)

    async def update(norad: int, group: list[Satellite], client: httpx.AsyncClient) -> None:
        async with sem:
            fresh = await _fetch_current_tle(client, norad)
        if fresh is None:
            return
        for row in group:
            row.tle_line1 = fresh.line1
            row.tle_line2 = fresh.line2
            if _is_placeholder_name(row.name) and not _is_placeholder_name(fresh.name):
                row.name = fresh.name

    async with httpx.AsyncClient(timeout=CELESTRAK_TIMEOUT, follow_redirects=True) as client:
        await asyncio.gather(*(update(norad, group, client) for norad, group in groups.items()))
    await db.flush()
    return rows


@router.get("", response_model=list[SatelliteResponse])
async def list_satellites(
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    return await _own_satellites(db, user)


@router.post("", response_model=SatelliteResponse, status_code=201)
async def add_satellite(
    payload: SatelliteCreate,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    norad = payload.norad_id or _norad_from_line1(payload.line1)
    name = payload.name
    if norad and _is_placeholder_name(name):
        resolved = await _celestrak_name_for_norad(norad)
        if resolved:
            name = resolved
        else:
            name = f"NORAD {norad}"
    satellite = Satellite(
        user_id=user.id,
        name=name,
        norad_id=norad,
        tle_line1=payload.line1,
        tle_line2=payload.line2,
        color=payload.color,
    )
    db.add(satellite)
    await db.flush()
    await db.refresh(satellite)
    return satellite


@router.delete("/{satellite_id}", status_code=204)
async def delete_satellite(
    satellite_id: int,
    user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    row = await db.get(Satellite, satellite_id)
    if row is None or row.user_id != user.id:
        raise HTTPException(status_code=404, detail="Satellite not found")
    await db.delete(row)
    return None
