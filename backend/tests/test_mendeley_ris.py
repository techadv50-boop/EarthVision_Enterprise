"""Pasted bibliographies become a Mendeley RIS file tagged for one folder."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.core.dependencies import get_current_user
from app.routers.mendeley import router as mendeley_router
from app.services.mendeley_ris import (
    build_mendeley_export,
    clean_folder_name,
    parse_reference_list,
    render_ris,
)


IEEE = """
[1] J. R. Landis and G. G. Koch, "The measurement of observer agreement for categorical data," Biometrics, vol. 33, no. 1, pp. 159-174, 1977. doi: 10.2307/2529310
[2] Q. McNemar, "Note on the sampling error of the difference between correlated proportions or percentages," Psychometrika, vol. 12, no. 2, pp. 153-157, 1947.
"""

APA = """
Landis, J. R., & Koch, G. G. (1977). The measurement of observer agreement for categorical data. Biometrics, 33(1), 159-174. https://doi.org/10.2307/2529310

McNemar, Q. (1947). Note on the sampling error of the difference between correlated proportions or percentages. Psychometrika, 12(2), 153-157.
"""

VANCOUVER = """
1. Landis JR, Koch GG. The measurement of observer agreement for categorical data. Biometrics. 1977;33(1):159-174.
2. McNemar Q. Note on the sampling error. Psychometrika. 1947;12(2):153-157.
"""

RIS = """
TY  - JOUR
AU  - Landis, J. R.
TI  - Observer agreement
PY  - 1977
DO  - 10.2307/2529310
KW  - existing
ER  -

TY  - JOUR
AU  - McNemar, Q.
TI  - Sampling error
PY  - 1947
ER  -
"""


def test_ieee_list_becomes_two_folder_records():
    built = build_mendeley_export(IEEE, "Chapter 3")
    assert built["count"] == 2
    assert built["filename"] == "Chapter-3.ris"
    assert built["folder_name"] == "Chapter 3"
    first, second = built["entries"]
    assert first.authors == ["Landis, J. R.", "Koch, G. G."]
    assert "observer agreement" in first.title.lower()
    assert first.journal == "Biometrics"
    assert first.year == "1977"
    assert first.volume == "33"
    assert first.issue == "1"
    assert first.page_start == "159"
    assert first.page_end == "174"
    assert first.doi == "10.2307/2529310"
    assert second.year == "1947"
    assert "McNemar" in second.authors[0]
    ris = built["ris"]
    assert ris.count("ER  -") == 2
    assert ris.count("KW  - Chapter 3") == 2
    assert "Chapter 3" in built["steps"][0]


def test_apa_blank_lines_and_doi_url():
    refs = parse_reference_list(APA)
    assert len(refs) == 2
    assert refs[0].authors[0].startswith("Landis")
    assert refs[0].authors[1].startswith("Koch")
    assert refs[0].year == "1977"
    assert refs[0].doi == "10.2307/2529310"
    assert "Biometrics" in refs[0].journal
    assert refs[0].volume == "33"
    assert refs[0].issue == "1"
    assert refs[0].page_start == "159"
    assert refs[0].page_end == "174"
    assert refs[1].year == "1947"


def test_vancouver_numbered_list():
    refs = parse_reference_list(VANCOUVER)
    assert len(refs) == 2
    assert refs[0].year == "1977"
    assert refs[0].volume == "33"
    assert refs[0].issue == "1"
    assert refs[0].page_start == "159"
    assert "observer agreement" in refs[0].title.lower()


def test_existing_ris_keeps_fields_and_adds_folder_keyword():
    refs = parse_reference_list(RIS)
    assert len(refs) == 2
    assert refs[0].title == "Observer agreement"
    assert refs[0].doi == "10.2307/2529310"
    assert refs[0].keywords == ["existing"]
    rendered = render_ris(refs, "Flood paper")
    assert "KW  - Flood paper" in rendered
    assert "KW  - existing" in rendered
    assert rendered.count("ER  -") == 2


def test_doi_only_lines():
    refs = parse_reference_list("10.2307/2529310\n10.1007/BF02295996\n")
    assert len(refs) == 2
    assert refs[0].doi == "10.2307/2529310"
    assert refs[1].doi == "10.1007/BF02295996"


def test_folder_name_rules():
    assert clean_folder_name("  Chapter   3 ") == "Chapter 3"
    for bad in ("", "   ", "bad/name", "bad:name", "x" * 81):
        try:
            clean_folder_name(bad)
        except ValueError:
            continue
        raise AssertionError(f"accepted {bad!r}")


def test_unstructured_line_is_kept_with_a_warning():
    refs = parse_reference_list("Some note that is not a bibliography entry")
    assert refs[0].title.startswith("Some note")
    assert refs[0].warning


def _mendeley_app() -> FastAPI:
    app = FastAPI()
    app.include_router(mendeley_router, prefix="/api/v1")
    app.dependency_overrides[get_current_user] = lambda: None
    return app


@pytest.mark.asyncio
async def test_mendeley_endpoint_returns_ris():
    transport = ASGITransport(app=_mendeley_app())
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/v1/mendeley/ris",
            json={"references": IEEE, "folder_name": "Chapter 3", "enrich": False},
        )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == 2
    assert body["filename"] == "Chapter-3.ris"
    assert "KW  - Chapter 3" in body["ris"]
    assert body["entries"][0]["doi"] == "10.2307/2529310"
    assert len(body["steps"]) == 5


@pytest.mark.asyncio
async def test_mendeley_endpoint_rejects_blank_folder():
    transport = ASGITransport(app=_mendeley_app())
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/api/v1/mendeley/ris",
            json={"references": IEEE, "folder_name": "   ", "enrich": False},
        )
    assert response.status_code == 400
