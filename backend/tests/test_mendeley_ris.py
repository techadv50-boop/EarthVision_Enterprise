"""Pasted bibliographies become a Mendeley RIS file tagged for one folder."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, MockTransport, Response

from app.core.dependencies import get_current_user
from app.routers.mendeley import router as mendeley_router
from app.services.mendeley_ris import (
    apply_crossref,
    build_mendeley_export,
    choose_crossref_hit,
    choose_openalex_hit,
    clean_folder_name,
    enrich_references,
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


def test_crossref_record_corrects_names_and_keeps_orcid():
    refs = parse_reference_list(
        '[1] J. R. Landis and G. G. Koch, "The measurement of observer agreement for categorical data," Biometrics, vol. 33, no. 1, pp. 159-174, 1977.'
    )
    apply_crossref(
        refs[0],
        {
            "DOI": "10.2307/2529310",
            "title": ["The measurement of observer agreement for categorical data"],
            "author": [
                {
                    "given": "J. Richard",
                    "family": "Landis",
                    "ORCID": "https://orcid.org/0000-0002-1825-0097",
                },
                {"given": "Gary G.", "family": "Koch"},
            ],
            "container-title": ["Biometrics"],
            "volume": "33",
            "issue": "1",
            "page": "159-174",
            "publisher": "Wiley",
            "ISSN": ["0006-341X"],
            "type": "journal-article",
            "issued": {"date-parts": [[1977]]},
        },
    )
    assert refs[0].authors == ["Landis, J. Richard", "Koch, Gary G."]
    assert refs[0].orcids == ["0000-0002-1825-0097", ""]
    assert refs[0].doi == "10.2307/2529310"
    assert refs[0].publisher == "Wiley"
    assert refs[0].issn == "0006-341X"
    assert refs[0].lookup == "Crossref"
    rendered = render_ris(refs, "Chapter 3")
    assert "ORCID: Landis, J. Richard: 0000-0002-1825-0097" in rendered
    assert "AU  - Landis, J. Richard" in rendered


def test_search_hit_rejects_a_different_paper():
    refs = parse_reference_list(
        "Landis, J. R. (1977). The measurement of observer agreement for categorical data. Biometrics."
    )
    chosen = choose_crossref_hit(
        refs[0],
        [
            {
                "title": ["A different study of water quality in rural Sindh"],
                "author": [{"family": "Ali", "given": "Asim"}],
                "issued": {"date-parts": [[1977]]},
                "DOI": "10.1000/wrong",
            },
            {
                "title": ["The measurement of observer agreement for categorical data"],
                "author": [{"family": "Landis", "given": "J. Richard"}],
                "issued": {"date-parts": [[1977]]},
                "DOI": "10.2307/2529310",
            },
        ],
    )
    assert chosen is not None
    assert chosen["DOI"] == "10.2307/2529310"


def test_compound_surname_matches_when_crossref_joins_the_middle_name():
    refs = parse_reference_list(
        "Kamanda, L. T. (2023). Critical Issues Affecting Compliance with Professional "
        "Codes of Conduct: A Case of Professional Construction Project Managers in South Africa. "
        "African Journal of Development Studies."
    )
    chosen = choose_crossref_hit(
        refs[0],
        [
            {
                "title": [
                    "Critical Issues Affecting Compliance with Professional Codes of Conduct: "
                    "A Case of Professional Construction Project Managers in South Africa"
                ],
                "author": [{"family": "Tatenda Kamanda", "given": "Learnmore"}],
                "issued": {"date-parts": [[2023]]},
                "DOI": "10.31920/2634-3649/2023/v13n1a15",
            }
        ],
    )
    assert chosen is not None
    assert chosen["DOI"] == "10.31920/2634-3649/2023/v13n1a15"


def test_exact_title_accepts_the_paper_when_the_pasted_names_are_cities():
    refs = parse_reference_list(
        'Lawrence, K. S. and Charlotte, N. C., "Assessment of the Relationship between '
        'Ethical Decision-Making and Human Dimensions of Construction Students,"'
    )
    assert [name.split(",")[0] for name in refs[0].authors] == ["Lawrence", "Charlotte"]
    chosen = choose_openalex_hit(
        refs[0],
        [
            {
                "display_name": (
                    "Assessment of the Relationship between Ethical Decision-Making "
                    "and Human Dimensions of Construction Students"
                ),
                "publication_year": 2022,
                "doi": "https://doi.org/10.29007/84vg",
                "authorships": [
                    {"author": {"display_name": "Rebecca Belay Kassa"}},
                    {"author": {"display_name": "Omar Nazih Maali"}},
                ],
            }
        ],
    )
    assert chosen is not None
    assert chosen["doi"] == "https://doi.org/10.29007/84vg"


@pytest.mark.asyncio
async def test_lookup_fills_doi_and_orcid_from_the_web():
    refs = parse_reference_list(
        "Landis, J. R., & Koch, G. G. (1977). The measurement of observer agreement for categorical data. Biometrics."
    )

    def handler(request):
        url = str(request.url)
        if "api.crossref.org/works" in url and "query.bibliographic" in url:
            return Response(
                200,
                json={
                    "message": {
                        "items": [
                            {
                                "DOI": "10.2307/2529310",
                                "title": ["The measurement of observer agreement for categorical data"],
                                "author": [
                                    {"given": "J. Richard", "family": "Landis"},
                                    {"given": "Gary G.", "family": "Koch"},
                                ],
                                "container-title": ["Biometrics"],
                                "issued": {"date-parts": [[1977]]},
                                "type": "journal-article",
                                "volume": "33",
                                "issue": "1",
                                "page": "159-174",
                            }
                        ]
                    }
                },
            )
        if "api.openalex.org/works/https://doi.org/10.2307/2529310" in url:
            return Response(
                200,
                json={
                    "id": "https://openalex.org/W1",
                    "display_name": "The measurement of observer agreement for categorical data",
                    "publication_year": 1977,
                    "ids": {"doi": "https://doi.org/10.2307/2529310"},
                    "authorships": [
                        {
                            "author": {
                                "display_name": "J. Richard Landis",
                                "orcid": "https://orcid.org/0000-0002-1825-0097",
                            }
                        },
                        {"author": {"display_name": "Gary G. Koch", "orcid": None}},
                    ],
                },
            )
        return Response(404)

    async with AsyncClient(transport=MockTransport(handler)) as client:
        await enrich_references(refs, client=client)

    assert refs[0].doi == "10.2307/2529310"
    assert refs[0].authors[0] == "Landis, J. Richard"
    assert refs[0].orcids[0] == "0000-0002-1825-0097"
    assert refs[0].lookup == "Crossref and OpenAlex"
    assert refs[0].warning == ""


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
