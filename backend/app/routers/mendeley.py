"""Paste references and download a RIS file for one Mendeley Desktop folder."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.dependencies import get_current_user
from app.models.user import User
from app.services.mendeley_ris import (
    build_mendeley_export,
    enrich_references,
    entry_payload,
    render_ris,
)

router = APIRouter(prefix="/mendeley", tags=["Mendeley"])
CurrentUser = Annotated[User, Depends(get_current_user)]


class MendeleyPasteIn(BaseModel):
    references: str = Field(min_length=1)
    folder_name: str = Field(min_length=1, max_length=80)
    enrich: bool = True


class MendeleyEntryOut(BaseModel):
    index: int
    authors: list[str]
    title: str
    journal: str
    year: str
    doi: str
    orcids: list[str] = []
    publisher: str = ""
    issn: str = ""
    lookup: str = ""
    warning: str


class MendeleyRisOut(BaseModel):
    folder_name: str
    filename: str
    count: int
    enriched: int = 0
    ris: str
    entries: list[MendeleyEntryOut]
    steps: list[str]


@router.post("/ris", response_model=MendeleyRisOut)
async def mendeley_ris(body: MendeleyPasteIn, _: CurrentUser) -> MendeleyRisOut:
    try:
        built = build_mendeley_export(body.references, body.folder_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    refs = built["entries"]
    if body.enrich:
        await enrich_references(refs)
        built["ris"] = render_ris(refs, built["folder_name"])
    return MendeleyRisOut(
        folder_name=built["folder_name"],
        filename=built["filename"],
        count=built["count"],
        enriched=sum(1 for ref in refs if ref.lookup),
        ris=built["ris"],
        entries=[MendeleyEntryOut(**entry_payload(ref)) for ref in refs],
        steps=built["steps"],
    )
