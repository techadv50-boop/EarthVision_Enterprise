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
class MendeleyRef:
    index: int
    raw: str
    authors: list[str] = field(default_factory=list)
    title: str = ""
    journal: str = ""
    year: str = ""
    volume: str = ""
    issue: str = ""
    page_start: str = ""
    page_end: str = ""
    doi: str = ""
    url: str = ""
    item_type: str = "GEN"
    keywords: list[str] = field(default_factory=list)
    warning: str = ""
    from_ris: bool = False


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
        keywords = [folder]
        for keyword in ref.keywords:
            if keyword != folder:
                keywords.append(keyword)
        for keyword in keywords:
            lines.append(_ris_line("KW", keyword))
        lines.append(_ris_line("N1", f"Mendeley folder: {folder}"))
        if not ref.from_ris and ref.raw:
            lines.append(_ris_line("N1", f"Original: {ref.raw}"))
        lines.append("ER  - ")
        blocks.append("\n".join(line for line in lines if line))
    return "\n\n".join(blocks) + "\n"


def _crossref_people(message: dict) -> list[str]:
    people: list[str] = []
    for item in message.get("author") or []:
        family = (item.get("family") or "").strip()
        given = (item.get("given") or "").strip()
        if family and given:
            people.append(f"{family}, {given}")
        elif family or given or item.get("name"):
            people.append(family or given or str(item.get("name")).strip())
        if len(people) >= 40:
            break
    return people


def apply_crossref(ref: MendeleyRef, message: dict) -> None:
    title = message.get("title")
    if isinstance(title, list):
        title = title[0] if title else ""
    if title:
        ref.title = _collapse(str(title))
    people = _crossref_people(message)
    if people:
        ref.authors = people
    venue = message.get("container-title")
    if isinstance(venue, list):
        venue = venue[0] if venue else ""
    if venue:
        ref.journal = _collapse(str(venue))
    for key in ("published-print", "published-online", "issued", "published", "created"):
        parts = ((message.get(key) or {}).get("date-parts") or [[None]])[0]
        if parts and parts[0]:
            ref.year = str(parts[0])
            break
    if message.get("volume"):
        ref.volume = str(message["volume"])
    if message.get("issue"):
        ref.issue = str(message["issue"])
    page = str(message.get("page") or "")
    page_match = re.search(r"(\d+)\s*[-–—]\s*(\d+)", page)
    if page_match:
        ref.page_start, ref.page_end = page_match.group(1), page_match.group(2)
    elif page.isdigit():
        ref.page_start = page
    doi = normalize_doi(message.get("DOI"))
    if doi:
        ref.doi = doi
        ref.url = ref.url or f"https://doi.org/{doi}"
    mapped = TY_FROM_CROSSREF.get(str(message.get("type") or ""))
    if mapped:
        ref.item_type = mapped
    ref.warning = ""


async def enrich_with_crossref(refs: list[MendeleyRef]) -> None:
    targets = [ref for ref in refs if ref.doi]
    if not targets:
        return
    settings = get_settings()
    mail = getattr(settings, "crossref_mailto", None) or "citation-assistant@example.com"
    headers = {"User-Agent": f"CitationAssistant/1.0 (mailto:{mail})"}
    semaphore = asyncio.Semaphore(8)

    async def one(client: httpx.AsyncClient, ref: MendeleyRef) -> None:
        async with semaphore:
            url = f"https://api.crossref.org/works/{quote(ref.doi, safe='/')}"
            try:
                response = await client.get(url)
            except httpx.HTTPError as exc:
                logger.info("Crossref lookup failed for {}: {}", ref.doi, exc)
                return
        if response.status_code != 200:
            return
        message = (response.json() or {}).get("message") or {}
        if message:
            apply_crossref(ref, message)

    timeout = httpx.Timeout(12.0)
    async with httpx.AsyncClient(timeout=timeout, headers=headers, follow_redirects=True) as client:
        await asyncio.gather(*(one(client, ref) for ref in targets))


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
        "warning": ref.warning,
    }
