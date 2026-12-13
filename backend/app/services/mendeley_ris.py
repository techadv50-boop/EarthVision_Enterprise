"""Paste a reference list and build a RIS file for one Mendeley Desktop folder.

Mendeley Desktop does not read a folder name out of the file. It files an
imported RIS into the folder that is highlighted when Add Files is used.
Every record still carries that folder name as a keyword so the batch can
be found again inside an existing library.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from urllib.parse import quote

import httpx

from app.core.config import get_settings
from app.core.logging import get_logger

logger = get_logger()

DOI_PREFIX_RE = re.compile(r"^(https?://)?(dx\.)?doi\.org/", re.IGNORECASE)


def normalize_doi(value: str | None) -> str | None:
    if not value:
        return None
    doi = DOI_PREFIX_RE.sub("", value.strip())
    doi = re.sub(r"^doi:\s*", "", doi, flags=re.IGNORECASE).strip().strip("/")
    return doi or None

MAX_REFERENCES = 300
MAX_CHARS = 500_000

DOI_RE = re.compile(r"\b10\.\d{4,9}/[-._;()/:A-Z0-9]+", re.IGNORECASE)
URL_RE = re.compile(r"https?://[^\s<>]+", re.IGNORECASE)
YEAR_RE = re.compile(r"\b((?:19|20)\d{2})\b")
APA_YEAR_RE = re.compile(r"\(((?:19|20)\d{2})[a-z]?\)\.?")
QUOTE_RE = re.compile(r"[\"“](?P<title>.+?)[\"”]\s*,?\s*(?P<rest>.*)\Z", re.DOTALL)
VOL_RE = re.compile(r"\bvol\.?\s*(\d+)", re.IGNORECASE)
ISSUE_RE = re.compile(r"\b(?:no|iss)\.?\s*(\d+)", re.IGNORECASE)
VOL_ISSUE_RE = re.compile(r"\b(\d+)\s*\((\d+)\)")
PAGES_RE = re.compile(
    r"\bpp?\.?\s*(\d{1,5})\s*[-–—]\s*(\d{1,5})",
    re.IGNORECASE,
)
PAGES_AFTER_ISSUE_RE = re.compile(
    r"\(\d+\)\s*,?\s*(\d{1,5})\s*[-–—]\s*(\d{1,5})"
)
VANCOUVER_RE = re.compile(
    r"^(?P<authors>.+?)\.\s+(?P<title>.+?)\.\s+(?P<journal>.+?)\.\s+"
    r"(?P<year>(?:19|20)\d{2});(?P<volume>\d+)"
    r"(?:\((?P<issue>\d+)\))?:(?P<start>\d+)(?:\s*[-–—]\s*(?P<end>\d+))?",
    re.DOTALL,
)
RIS_TAG_RE = re.compile(r"^([A-Z0-9]{2})\s+-\s?(.*)$")
NUMBERED_SPLIT_RE = re.compile(r"(?m)(?=^\[\d+\]\s+|^\d{1,3}[.)]\s+\S)")
LEADING_NUMBER_RE = re.compile(r"^\s*(?:\[\d+\]|\d{1,3}[.)])\s+")

TY_FROM_CROSSREF = {
    "journal-article": "JOUR",
    "book": "BOOK",
    "book-chapter": "CHAP",
    "proceedings-article": "CONF",
    "posted-content": "GEN",
    "report": "RPRT",
    "dissertation": "THES",
}


@dataclass
class Person:
    name: str
    orcid: str = ""


@dataclass
class MendeleyRef:
    index: int
    raw: str
    authors: list[str] = field(default_factory=list)
    orcids: list[str] = field(default_factory=list)
    title: str = ""
    journal: str = ""
    year: str = ""
    volume: str = ""
    issue: str = ""
    page_start: str = ""
    page_end: str = ""
    doi: str = ""
    url: str = ""
    publisher: str = ""
    issn: str = ""
    item_type: str = "GEN"
    keywords: list[str] = field(default_factory=list)
    warning: str = ""
    from_ris: bool = False
    lookup: str = ""


def clean_folder_name(name: str) -> str:
    folder = re.sub(r"\s+", " ", (name or "")).strip()
    if not folder:
        raise ValueError("Type the Mendeley folder name.")
    if len(folder) > 80:
        raise ValueError("Folder name must be 80 characters or fewer.")
    if re.search(r'[\\/:*?"<>|]', folder):
        raise ValueError('Folder name cannot include \\ / : * ? " < > |')
    return folder


def ris_filename(folder: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "-", folder).strip("-") or "mendeley-folder"
    return f"{slug[:60]}.ris"


def import_steps(folder: str, filename: str) -> list[str]:
    return [
        f'In Mendeley Desktop, right-click the left panel and choose Create Folder. Name it exactly: {folder}',
        f'Click the folder "{folder}" once so it stays highlighted. Leave All Documents unselected.',
        f'Open the File menu and click Add Files. Choose the downloaded file {filename}.',
        f'The references are filed in "{folder}". Then click File and Synchronize Library, or press F5.',
        "In Word, open the References tab and click Refresh in the Mendeley group. Insert Citation can then find them.",
    ]


def _collapse(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip(" ,;.")


def _strip_ids(text: str) -> tuple[str, str, str]:
    doi_match = DOI_RE.search(text)
    doi = ""
    if doi_match:
        doi = (normalize_doi(doi_match.group(0).rstrip(".,;")) or "").rstrip(".,;)")
    url_match = URL_RE.search(text)
    url = ""
    if url_match:
        url = url_match.group(0).rstrip(".,;)")
        if "doi.org/" in url.lower() and not doi:
            doi = normalize_doi(url) or ""
    work = DOI_RE.sub(" ", text)
    work = URL_RE.sub(" ", work)
    work = re.sub(r"\b(?:doi|available at|retrieved from)\s*:?\s*", " ", work, flags=re.IGNORECASE)
    return _collapse(work), doi, url or (f"https://doi.org/{doi}" if doi else "")


def _year_from(text: str) -> str:
    years = YEAR_RE.findall(text)
    if not years:
        return ""
    return years[-1]


def _pages_volume(text: str) -> tuple[str, str, str, str]:
    volume = ""
    issue = ""
    start = ""
    end = ""
    vol = VOL_RE.search(text)
    if vol:
        volume = vol.group(1)
    iss = ISSUE_RE.search(text)
    if iss:
        issue = iss.group(1)
    both = VOL_ISSUE_RE.search(text)
    if both and not volume:
        volume = both.group(1)
        issue = issue or both.group(2)
    pages = PAGES_RE.search(text) or PAGES_AFTER_ISSUE_RE.search(text)
    if pages:
        start, end = pages.group(1), pages.group(2)
    return volume, issue, start, end


def _person_to_ris(name: str) -> str:
    cleaned = re.sub(r"\s+", " ", name).strip(" ,;.")
    cleaned = re.sub(r"\s+et al\.?$", "", cleaned, flags=re.IGNORECASE).strip(" ,")
    if not cleaned:
        return ""
    if "," in cleaned:
        family, _, given = cleaned.partition(",")
        family = family.strip()
        given = given.strip()
        if family and given:
            return f"{family}, {given}"
        return family or given
    parts = cleaned.split()
    if len(parts) == 1:
        return parts[0]
    if re.fullmatch(r"[A-Z]\.?", parts[-1]):
        return cleaned
    family = parts[-1]
    given = " ".join(parts[:-1])
    return f"{family}, {given}"


def _split_people(raw: str) -> list[str]:
    blob = _collapse(raw)
    blob = re.sub(r"\s+et al\.?$", "", blob, flags=re.IGNORECASE)
    if not blob:
        return []
    chunks = re.split(r"\s*(?:&| and )\s*", blob, flags=re.IGNORECASE)
    people: list[str] = []
    for chunk in chunks:
        pieces = [chunk]
        if chunk.count(",") >= 2:
            pieces = [part.strip() for part in re.split(r",\s+(?=[A-Z][^,]{1,40},\s)", chunk) if part.strip()]
            if len(pieces) == 1:
                pieces = [part.strip() for part in chunk.split(";") if part.strip()]
        for piece in pieces:
            name = _person_to_ris(piece)
            if name:
                people.append(name)
    return people[:40]


def _item_type(journal: str, raw: str) -> str:
    blob = f"{journal} {raw}".lower()
    if "proceedings" in blob or "conference" in blob:
        return "CONF"
    if journal:
        return "JOUR"
    if re.search(r"\bbook\b", blob):
        return "BOOK"
    return "GEN"


def _apply_tail(ref: MendeleyRef, tail: str) -> None:
    volume, issue, start, end = _pages_volume(tail)
    ref.volume = ref.volume or volume
    ref.issue = ref.issue or issue
    ref.page_start = ref.page_start or start
    ref.page_end = ref.page_end or end
    if not ref.year:
        ref.year = _year_from(tail)


def parse_prose(raw: str, index: int) -> MendeleyRef:
    original = raw.strip()
    stripped = LEADING_NUMBER_RE.sub("", original).strip()
    work, doi, url = _strip_ids(stripped)
    ref = MendeleyRef(index=index, raw=original, doi=doi, url=url, year=_year_from(work))

    quoted = QUOTE_RE.search(work)
    apa = APA_YEAR_RE.search(work)
    vancouver = VANCOUVER_RE.search(work)

    if quoted and (apa is None or quoted.start() < apa.start()):
        ref.authors = _split_people(work[: quoted.start()])
        ref.title = _collapse(quoted.group("title"))
        rest = quoted.group("rest")
        journal = re.split(r",\s*(?:vol\.?|no\.?|pp?\.?|(?:19|20)\d{2}\b)", rest, maxsplit=1, flags=re.IGNORECASE)[0]
        ref.journal = _collapse(journal)
        _apply_tail(ref, rest)
    elif apa:
        ref.year = apa.group(1)
        ref.authors = _split_people(work[: apa.start()])
        rest = work[apa.end() :].strip(" .")
        sentences = [part.strip() for part in re.split(r"\.\s+", rest) if part.strip()]
        if sentences:
            ref.title = _collapse(sentences[0])
        if len(sentences) > 1:
            journal_blob = sentences[1]
            ref.journal = _collapse(re.split(r",\s*\d", journal_blob, maxsplit=1)[0])
            _apply_tail(ref, ". ".join(sentences[1:]))
        else:
            _apply_tail(ref, rest)
    elif vancouver:
        ref.authors = _split_people(vancouver.group("authors"))
        ref.title = _collapse(vancouver.group("title"))
        ref.journal = _collapse(vancouver.group("journal"))
        ref.year = vancouver.group("year")
        ref.volume = vancouver.group("volume")
        ref.issue = vancouver.group("issue") or ""
        ref.page_start = vancouver.group("start")
        ref.page_end = vancouver.group("end") or ""
    else:
        ref.title = work[:500]
        ref.warning = (
            "Authors and title could not be split. The full line is the title. "
            "You can correct the fields in Mendeley after import."
        )
        _apply_tail(ref, work)

    if not ref.title:
        ref.title = work[:500] or "Untitled reference"
        ref.warning = ref.warning or "Title was missing, so the full line was used."
    if not ref.authors and "could not be split" not in ref.warning:
        ref.warning = (ref.warning + " " if ref.warning else "") + "No authors were detected."
    ref.item_type = _item_type(ref.journal, original)
    if doi and not ref.url:
        ref.url = f"https://doi.org/{doi}"
    return ref


def _is_ris(text: str) -> bool:
    return bool(re.search(r"(?m)^TY\s+-\s+\S+", text)) and bool(re.search(r"(?m)^ER\s+-", text))


def _parse_ris_record(block: str, index: int) -> MendeleyRef:
    ref = MendeleyRef(index=index, raw=block.strip(), from_ris=True)
    for line in block.splitlines():
        match = RIS_TAG_RE.match(line.strip())
        if not match:
            continue
        tag, value = match.group(1), value_of(match.group(2))
        if tag in {"AU", "A1"} and value:
            ref.authors.append(value)
        elif tag in {"TI", "T1"} and value and not ref.title:
            ref.title = value
        elif tag in {"T2", "JO", "JF", "JA"} and value and not ref.journal:
            ref.journal = value
        elif tag in {"PY", "Y1"} and value and not ref.year:
            year = YEAR_RE.search(value)
            ref.year = year.group(1) if year else value[:4]
        elif tag == "VL" and value:
            ref.volume = value
        elif tag == "IS" and value and not ref.issue:
            ref.issue = value
        elif tag == "SP" and value:
            ref.page_start = value
        elif tag == "EP" and value:
            ref.page_end = value
        elif tag == "DO" and value and not ref.doi:
            ref.doi = normalize_doi(value) or value
        elif tag in {"UR", "L1"} and value and not ref.url:
            ref.url = value
        elif tag == "TY" and value:
            ref.item_type = value.upper()[:4]
        elif tag == "KW" and value:
            ref.keywords.append(value)
    if not ref.title:
        ref.title = "Untitled reference"
        ref.warning = "This RIS record had no title."
    if ref.doi and not ref.url:
        ref.url = f"https://doi.org/{ref.doi}"
    return ref


def value_of(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


def split_references(text: str) -> list[str]:
    cleaned = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        return []
    if _is_ris(cleaned):
        blocks = re.split(r"(?m)^ER\s+-\s*$", cleaned)
        records = []
        for block in blocks:
            if re.search(r"(?m)^TY\s+-", block):
                records.append(block.strip())
        return records
    numbered = [part.strip() for part in NUMBERED_SPLIT_RE.split(cleaned) if part.strip()]
    if len(numbered) >= 2:
        return numbered
    blocks = [part.strip() for part in re.split(r"\n\s*\n", cleaned) if part.strip()]
    if len(blocks) >= 2:
        return blocks
    lines = [line.strip() for line in cleaned.splitlines() if line.strip()]
    year_lines = [line for line in lines if YEAR_RE.search(line) or DOI_RE.search(line)]
    if len(lines) >= 2 and len(year_lines) >= max(2, int(len(lines) * 0.6)):
        return lines
    return [cleaned]


def parse_reference_list(text: str) -> list[MendeleyRef]:
    if len(text or "") > MAX_CHARS:
        raise ValueError(f"Paste at most {MAX_CHARS:,} characters.")
    chunks = split_references(text or "")
    if not chunks:
        raise ValueError("Paste at least one reference.")
    if len(chunks) > MAX_REFERENCES:
        raise ValueError(f"Paste at most {MAX_REFERENCES} references at a time.")
    ris_input = _is_ris(text or "")
    refs: list[MendeleyRef] = []
    for index, chunk in enumerate(chunks, start=1):
        refs.append(_parse_ris_record(chunk, index) if ris_input else parse_prose(chunk, index))
    return refs


def _ris_line(tag: str, value: str) -> str:
    cleaned = value_of(value).replace("\n", " ")
    if not cleaned:
        return ""
    return f"{tag}  - {cleaned}"


def render_ris(refs: list[MendeleyRef], folder: str) -> str:
    blocks: list[str] = []
    for ref in refs:
        lines = [_ris_line("TY", ref.item_type or "GEN")]
        for author in ref.authors:
            lines.append(_ris_line("AU", author))
        lines.append(_ris_line("TI", ref.title))
        if ref.journal:
            lines.append(_ris_line("T2", ref.journal))
            if ref.item_type == "JOUR":
                lines.append(_ris_line("JO", ref.journal))
        if ref.year:
            lines.append(_ris_line("PY", ref.year))
        if ref.volume:
            lines.append(_ris_line("VL", ref.volume))
        if ref.issue:
            lines.append(_ris_line("IS", ref.issue))
        if ref.page_start:
            lines.append(_ris_line("SP", ref.page_start))
        if ref.page_end:
            lines.append(_ris_line("EP", ref.page_end))
        if ref.doi:
            lines.append(_ris_line("DO", ref.doi))
        if ref.url:
            lines.append(_ris_line("UR", ref.url))
        if ref.publisher:
            lines.append(_ris_line("PB", ref.publisher))
        if ref.issn:
            lines.append(_ris_line("SN", ref.issn))
        keywords = [folder]
        for keyword in ref.keywords:
            if keyword != folder:
                keywords.append(keyword)
        for keyword in keywords:
            lines.append(_ris_line("KW", keyword))
        notes = [f"Mendeley folder: {folder}"]
        if ref.lookup:
            notes.append(f"Web record: {ref.lookup}")
        orcids = list(ref.orcids) + [""] * max(0, len(ref.authors) - len(ref.orcids))
        for name, orcid in zip(ref.authors, orcids):
            if orcid:
                notes.append(f"ORCID: {name}: {orcid}")
        if not ref.from_ris and ref.raw:
            notes.append(f"Original: {ref.raw}")
        lines.append(_ris_line("N1", " | ".join(notes)))
        lines.append("ER  - ")
        blocks.append("\n".join(line for line in lines if line))
    return "\n\n".join(blocks) + "\n"


ORCID_RE = re.compile(r"(\d{4}-\d{4}-\d{4}-\d{3}[\dXx])")
_TITLE_STOP = {
    "the",
    "a",
    "an",
    "of",
    "and",
    "for",
    "in",
    "on",
    "to",
    "with",
    "from",
    "by",
}


def orcid_id(value: str | None) -> str:
    if not value:
        return ""
    match = ORCID_RE.search(str(value))
    return match.group(1).upper() if match else ""


def _family(name: str) -> str:
    family = name.split(",")[0].strip().lower()
    return re.sub(r"[^a-z]", "", family)


def _given(name: str) -> str:
    if "," not in name:
        return ""
    return name.split(",", 1)[1].strip()


def _title_tokens(text: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return {word for word in words if len(word) > 2 and word not in _TITLE_STOP}


def title_contained(candidate: str, pasted: str) -> float:
    tokens = _title_tokens(candidate)
    if len(tokens) < 3:
        return 0.0
    pasted_tokens = _title_tokens(pasted)
    return len(tokens & pasted_tokens) / len(tokens)


def _year_ok(pasted: str, found: str) -> bool:
    if not pasted or not found or not pasted.isdigit() or not found.isdigit():
        return True
    return abs(int(pasted) - int(found)) <= 1


def _name_tokens(name: str) -> list[str]:
    family = name.split(",")[0].lower()
    return re.findall(r"[a-z]{2,}", family)


def _same_person(pasted: str, found: str) -> bool:
    left = _name_tokens(pasted)
    right = _name_tokens(found)
    if not left or not right:
        return False
    surname = left[-1]
    other = right[-1]
    return surname == other or surname in right or other in left


def _authors_ok(pasted: list[str], found: list[str]) -> bool:
    if not pasted:
        return True
    return any(_same_person(name, other) for name in pasted for other in found)


def _title_overlap(candidate: str, pasted: str) -> float:
    cand = _title_tokens(candidate)
    past = _title_tokens(pasted)
    if len(cand) < 4 or len(past) < 4:
        return 0.0
    shared = len(cand & past)
    return min(shared / len(cand), shared / len(past))


def _pasted_title(ref: MendeleyRef) -> str:
    if ref.title and "could not be split" not in ref.warning and ref.title != "Untitled reference":
        return ref.title
    return ref.raw or ref.title


def accept_web_hit(ref: MendeleyRef, title: str, year: str, author_names: list[str]) -> bool:
    pasted = _pasted_title(ref)
    if not _year_ok(ref.year, year):
        return False
    # A near-exact title is the same paper even when the pasted names are cities or a shortened surname.
    if _title_overlap(title, pasted) >= 0.9:
        return True
    if not _authors_ok(ref.authors, author_names):
        return False
    needed = 0.72 if ref.authors else 0.9
    return title_contained(title, pasted) >= needed


def _crossref_people(message: dict) -> list[Person]:
    people: list[Person] = []
    authors = message.get("author") or []
    if not isinstance(authors, list):
        authors = []
    particles = {"van", "von", "de", "da", "di", "del", "der", "den", "la", "le", "st", "bin", "al"}
    for item in authors:
        family = (item.get("family") or "").strip()
        given = (item.get("given") or "").strip()
        words = [word for word in family.split() if word]
        if len(words) > 1 and not any(word.lower().strip(".") in particles for word in words):
            given = f"{given} {' '.join(words[:-1])}".strip()
            family = words[-1]
        if family and given:
            name = f"{family}, {given}"
        elif family or given or item.get("name"):
            name = family or given or str(item.get("name")).strip()
        else:
            continue
        people.append(Person(name=name, orcid=orcid_id(item.get("ORCID"))))
        if len(people) >= 40:
            break
    return people


def _crossref_year(message: dict) -> str:
    for key in ("published-print", "published-online", "issued", "published", "created"):
        parts = ((message.get(key) or {}).get("date-parts") or [[None]])[0]
        if parts and parts[0]:
            return str(parts[0])
    return ""


def _crossref_title(message: dict) -> str:
    title = message.get("title")
    if isinstance(title, list):
        title = title[0] if title else ""
    return _collapse(str(title or ""))


def _openalex_people(work: dict) -> list[Person]:
    people: list[Person] = []
    rows = work.get("authorships") or []
    if not isinstance(rows, list):
        rows = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        author = row.get("author") or {}
        display = (author.get("display_name") or row.get("raw_author_name") or "").strip()
        if not display:
            continue
        people.append(Person(name=_person_to_ris(display), orcid=orcid_id(author.get("orcid"))))
        if len(people) >= 40:
            break
    return people


def _openalex_title(work: dict) -> str:
    return _collapse(str(work.get("display_name") or work.get("title") or ""))


def _openalex_year(work: dict) -> str:
    year = work.get("publication_year")
    return str(year) if year else ""


def _openalex_journal(work: dict) -> str:
    location = work.get("primary_location") or {}
    source = location.get("source") or {}
    return _collapse(str(source.get("display_name") or ""))


def _openalex_doi(work: dict) -> str:
    ids = work.get("ids") or {}
    return normalize_doi(ids.get("doi") or work.get("doi")) or ""


def merge_people(primary: list[Person], extra: list[Person]) -> list[Person]:
    if not primary:
        return extra
    merged: list[Person] = []
    for person in primary:
        other = next((candidate for candidate in extra if _same_person(person.name, candidate.name)), None)
        name = person.name
        orcid = person.orcid
        if other:
            orcid = orcid or other.orcid
            if len(_given(other.name)) > len(_given(name)):
                name = other.name
        merged.append(Person(name=name, orcid=orcid))
    return merged


def _apply_people(ref: MendeleyRef, people: list[Person]) -> None:
    if not people:
        return
    ref.authors = [person.name for person in people]
    ref.orcids = [person.orcid for person in people]


def apply_crossref(ref: MendeleyRef, message: dict) -> None:
    title = _crossref_title(message)
    if title:
        ref.title = title
    _apply_people(ref, _crossref_people(message))
    venue = message.get("container-title")
    if isinstance(venue, list):
        venue = venue[0] if venue else ""
    if venue:
        ref.journal = _collapse(str(venue))
    year = _crossref_year(message)
    if year:
        ref.year = year
    if message.get("volume"):
        ref.volume = str(message["volume"])
    if message.get("issue"):
        ref.issue = str(message["issue"])
    page = str(message.get("page") or "")
    page_match = re.search(r"(\d+)\s*[-–—]\s*(\d+)", page)
    if page_match:
        start, end = page_match.group(1), page_match.group(2)
        if start.isdigit() and end.isdigit() and int(start) > int(end):
            start, end = end, start
        ref.page_start, ref.page_end = start, end
    elif page.isdigit():
        ref.page_start = page
    doi = normalize_doi(message.get("DOI"))
    if doi:
        ref.doi = doi
        ref.url = f"https://doi.org/{doi}"
    if message.get("publisher"):
        ref.publisher = _collapse(str(message["publisher"]))
    issn = message.get("ISSN")
    if isinstance(issn, list) and issn:
        ref.issn = str(issn[0])
    elif isinstance(issn, str) and issn:
        ref.issn = issn
    mapped = TY_FROM_CROSSREF.get(str(message.get("type") or ""))
    if mapped:
        ref.item_type = mapped
    ref.warning = ""
    ref.lookup = "Crossref"


def apply_openalex(ref: MendeleyRef, work: dict, *, bibliographic: bool) -> None:
    people = _openalex_people(work)
    if bibliographic:
        title = _openalex_title(work)
        if title:
            ref.title = title
        _apply_people(ref, people)
        journal = _openalex_journal(work)
        if journal:
            ref.journal = journal
        year = _openalex_year(work)
        if year:
            ref.year = year
        biblio = work.get("biblio") or {}
        if biblio.get("volume"):
            ref.volume = str(biblio["volume"])
        if biblio.get("issue"):
            ref.issue = str(biblio["issue"])
        if biblio.get("first_page"):
            ref.page_start = str(biblio["first_page"])
        if biblio.get("last_page"):
            ref.page_end = str(biblio["last_page"])
        doi = _openalex_doi(work)
        if doi:
            ref.doi = doi
            ref.url = f"https://doi.org/{doi}"
        ref.warning = ""
        ref.lookup = "OpenAlex"
        return
    if not people:
        return
    current = [
        Person(name, ref.orcids[index] if index < len(ref.orcids) else "")
        for index, name in enumerate(ref.authors)
    ]
    _apply_people(ref, merge_people(current, people))
    if ref.lookup == "Crossref":
        ref.lookup = "Crossref and OpenAlex"
    elif not ref.lookup:
        ref.lookup = "OpenAlex"


def choose_crossref_hit(ref: MendeleyRef, items: list[dict]) -> dict | None:
    for item in items:
        names = [person.name for person in _crossref_people(item)]
        if accept_web_hit(ref, _crossref_title(item), _crossref_year(item), names):
            return item
    return None


def choose_openalex_hit(ref: MendeleyRef, works: list[dict]) -> dict | None:
    for work in works:
        names = [person.name for person in _openalex_people(work)]
        if accept_web_hit(ref, _openalex_title(work), _openalex_year(work), names):
            return work
    return None


def _mailto() -> str:
    settings = get_settings()
    return getattr(settings, "crossref_mailto", None) or "citation-assistant@example.com"


async def _get_json(client: httpx.AsyncClient, url: str, params: dict | None = None) -> dict | None:
    try:
        response = await client.get(url, params=params)
    except httpx.HTTPError as exc:
        logger.info("Web lookup failed for {}: {}", url, exc)
        return None
    if response.status_code != 200:
        return None
    try:
        body = response.json()
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


async def _fetch_crossref_doi(client: httpx.AsyncClient, doi: str) -> dict | None:
    body = await _get_json(client, f"https://api.crossref.org/works/{quote(doi, safe='/')}")
    message = (body or {}).get("message") or None
    return message if isinstance(message, dict) else None


async def _search_crossref(client: httpx.AsyncClient, ref: MendeleyRef) -> dict | None:
    query = _pasted_title(ref)[:400]
    if len(_title_tokens(query)) < 3:
        return None

    async def run(with_author: bool) -> dict | None:
        params: dict[str, str | int] = {"query.bibliographic": query, "rows": 8}
        families = [_family(name) for name in ref.authors if _family(name)]
        if with_author and families:
            params["query.author"] = families[0]
        body = await _get_json(client, "https://api.crossref.org/works", params)
        items = ((body or {}).get("message") or {}).get("items") or []
        if not isinstance(items, list):
            return None
        return choose_crossref_hit(ref, [item for item in items if isinstance(item, dict)])

    found = await run(True)
    if found or not ref.authors:
        return found
    return await run(False)


async def _fetch_openalex_doi(client: httpx.AsyncClient, doi: str) -> dict | None:
    body = await _get_json(
        client,
        f"https://api.openalex.org/works/https://doi.org/{quote(doi, safe='/')}",
        {"mailto": _mailto()},
    )
    if not body or body.get("error") or not (body.get("id") or body.get("display_name")):
        return None
    return body


async def _search_openalex(client: httpx.AsyncClient, ref: MendeleyRef) -> dict | None:
    query = _pasted_title(ref)[:400]
    if len(_title_tokens(query)) < 3:
        return None
    mail = _mailto()

    async def run(with_year: bool) -> dict | None:
        params: dict[str, str | int] = {"search": query, "per-page": 5, "mailto": mail}
        if with_year and ref.year.isdigit():
            params["filter"] = f"publication_year:{ref.year}"
        body = await _get_json(client, "https://api.openalex.org/works", params)
        results = (body or {}).get("results") or []
        if not isinstance(results, list):
            return None
        return choose_openalex_hit(ref, [item for item in results if isinstance(item, dict)])

    found = await run(True)
    if found or not ref.year.isdigit():
        return found
    return await run(False)


def _mark_unmatched(ref: MendeleyRef, had_doi: bool) -> None:
    if had_doi:
        note = "Could not find this DOI on Crossref, OpenAlex, or Semantic Scholar. The pasted text was kept."
    else:
        note = "No matching record on Crossref, OpenAlex, or Semantic Scholar. The pasted text was kept."
    ref.warning = f"{ref.warning} {note}".strip() if ref.warning else note


def _semantic_people(paper: dict) -> list[Person]:
    people: list[Person] = []
    authors = paper.get("authors") or []
    if not isinstance(authors, list):
        return people
    for author in authors:
        if not isinstance(author, dict):
            continue
        name = _person_to_ris(str(author.get("name") or ""))
        if not name:
            continue
        people.append(Person(name=name, orcid=""))
        if len(people) >= 40:
            break
    return people


def apply_semantic_scholar(ref: MendeleyRef, paper: dict) -> None:
    title = _collapse(str(paper.get("title") or ""))
    if title:
        ref.title = title
    _apply_people(ref, _semantic_people(paper))
    journal = paper.get("journal") if isinstance(paper.get("journal"), dict) else {}
    venue = str((journal or {}).get("name") or paper.get("venue") or "")
    if venue:
        ref.journal = _collapse(venue)
    if paper.get("year"):
        ref.year = str(paper["year"])
    external = paper.get("externalIds") if isinstance(paper.get("externalIds"), dict) else {}
    doi = normalize_doi((external or {}).get("DOI"))
    if doi:
        ref.doi = doi
        ref.url = f"https://doi.org/{doi}"
    ref.warning = ""
    ref.lookup = "Semantic Scholar"


async def _search_semantic_scholar(client: httpx.AsyncClient, ref: MendeleyRef) -> dict | None:
    query = _pasted_title(ref)[:300]
    if len(_title_tokens(query)) < 3:
        return None
    body = await _get_json(
        client,
        "https://api.semanticscholar.org/graph/v1/paper/search",
        {
            "query": query,
            "limit": 5,
            "fields": "title,year,authors,externalIds,venue,journal",
        },
    )
    papers = (body or {}).get("data") or []
    if not isinstance(papers, list):
        return None
    for paper in papers:
        if not isinstance(paper, dict):
            continue
        names = [person.name for person in _semantic_people(paper)]
        year = str(paper.get("year") or "")
        if accept_web_hit(ref, _collapse(str(paper.get("title") or "")), year, names):
            return paper
    return None


def _openalex_accepted(ref: MendeleyRef, work: dict | None, had_doi: bool) -> bool:
    if not work:
        return False
    if had_doi:
        return True
    return accept_web_hit(
        ref,
        _openalex_title(work),
        _openalex_year(work),
        [person.name for person in _openalex_people(work)],
    )


async def _enrich_one(client: httpx.AsyncClient, ref: MendeleyRef, semaphore: asyncio.Semaphore) -> None:
    had_doi = bool(ref.doi)
    async with semaphore:
        crossref_msg = None
        openalex_work = None
        if ref.doi:
            crossref_msg, openalex_work = await asyncio.gather(
                _fetch_crossref_doi(client, ref.doi),
                _fetch_openalex_doi(client, ref.doi),
            )
        if crossref_msg is None and not had_doi:
            crossref_msg = await _search_crossref(client, ref)
        if openalex_work is None:
            doi = normalize_doi((crossref_msg or {}).get("DOI")) or ""
            if doi:
                openalex_work = await _fetch_openalex_doi(client, doi)
            elif not had_doi:
                openalex_work = await _search_openalex(client, ref)
        scholar_paper = None
        if crossref_msg is None and not _openalex_accepted(ref, openalex_work, had_doi) and not had_doi:
            scholar_paper = await _search_semantic_scholar(client, ref)
            external = (scholar_paper or {}).get("externalIds") if isinstance((scholar_paper or {}).get("externalIds"), dict) else {}
            doi = normalize_doi((external or {}).get("DOI")) or ""
            if doi and crossref_msg is None:
                crossref_msg = await _fetch_crossref_doi(client, doi)
            if doi and openalex_work is None:
                openalex_work = await _fetch_openalex_doi(client, doi)
    if crossref_msg:
        apply_crossref(ref, crossref_msg)
        if openalex_work:
            apply_openalex(ref, openalex_work, bibliographic=False)
        return
    if _openalex_accepted(ref, openalex_work, had_doi):
        apply_openalex(ref, openalex_work, bibliographic=True)
        return
    if scholar_paper:
        apply_semantic_scholar(ref, scholar_paper)
        return
    _mark_unmatched(ref, had_doi)


async def enrich_references(
    refs: list[MendeleyRef],
    client: httpx.AsyncClient | None = None,
) -> None:
    if not refs:
        return
    mail = _mailto()
    headers = {"User-Agent": f"CitationAssistant/1.0 (mailto:{mail})"}
    semaphore = asyncio.Semaphore(6)
    owns_client = client is None
    if client is None:
        client = httpx.AsyncClient(timeout=httpx.Timeout(12.0), headers=headers, follow_redirects=True)
    try:
        await asyncio.gather(*(_enrich_one(client, ref, semaphore) for ref in refs))
    finally:
        if owns_client:
            await client.aclose()


async def enrich_with_crossref(refs: list[MendeleyRef]) -> None:
    await enrich_references(refs)


def build_mendeley_export(text: str, folder_name: str) -> dict:
    folder = clean_folder_name(folder_name)
    refs = parse_reference_list(text)
    filename = ris_filename(folder)
    return {
        "folder_name": folder,
        "filename": filename,
        "count": len(refs),
        "ris": render_ris(refs, folder),
        "entries": refs,
        "steps": import_steps(folder, filename),
    }


def entry_payload(ref: MendeleyRef) -> dict:
    return {
        "index": ref.index,
        "authors": ref.authors,
        "title": ref.title,
        "journal": ref.journal,
        "year": ref.year,
        "doi": ref.doi,
        "orcids": list(ref.orcids),
        "publisher": ref.publisher,
        "issn": ref.issn,
        "lookup": ref.lookup,
        "warning": ref.warning,
    }
