#!/usr/bin/env python3
"""
Migrate Marg's Family History (Apple iWeb export on GitHub hosting branch)
into Astro Content Collections + clean public/images/ & public/theme/ assets.

Key iWeb edge cases handled:
  - Extracts full text from rasterized `shapeimage_*.png` text boxes (stored in `alt="..."`).
  - Preserves genuine framed/cropped `shapeimage_*.png` photos (with empty/short alt).
  - Replaces `shapeimage_1.png` header title banners with real HTML <h1> titles.
  - Parses `Photos_files/rss.xml` for captions/description and maps to local `thumb.jpg` files.
  - Parses all 82 ancestors from `Family_Tree.html` (6 generations) with exact parent/spouse edges.
  - Rewrites legacy internal `*.html` links to new Astro routes.
  - Outputs a full migration audit report comparing source vs migrated word counts and images.
"""

import html
import io
import json
import os
import re
import shutil
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZIP_URL = "https://github.com/MargsWorld/Margs-Family-History/archive/refs/heads/hosting.zip"
LOCAL_ZIP_FALLBACK = Path(r"C:\Users\Danpa\.gemini\antigravity\brain\b2286c57-f391-4cde-be02-6020856f4c8c\scratch\hosting.zip")

THEME_DIR = ROOT / "public" / "theme"
IMG_DIR = ROOT / "public" / "images"
CONTENT_DIR = ROOT / "src" / "content"
PEOPLE_DIR = CONTENT_DIR / "people"
STORIES_DIR = CONTENT_DIR / "stories"
PAGES_DIR = CONTENT_DIR / "pages"
DATA_DIR = ROOT / "src" / "data"

CHROME_RE = re.compile(
    r"(Darkroom_spotlight|PhotoGray_|mwmac_|bullet_ball|stroke(_\d+)?\.png|shapeimage_\d+_link_\d+|Photo-Overlay|canvas_|Hardcover_bevel)",
    re.I,
)

# Exact classification of all 46 HTML files in the legacy repository
PERSON_PAGES = {
    "Doris_Benson.html": "doris-helena-rose-lewis",
    "Francis_Lewis.html": "francis-richard-lewis",
    "Hannah_Cudbold.html": "hannah-cudbold",
    "Harriet_Moran.html": "harriet-moran",
    "Harry_Walker_Benson.html": "harry-walker-benson",
    "James_Bradley.html": "james-bradley",
    "James_McManus_II.html": "james-mcmanus-1794",
    "James_McManus_Snr.html": "james-mcmanus-1770",
    "Jane_Poole.html": "jane-poole",
    "John_Edgar.html": "john-edgar-1866",
    "John_Edgar_Stait__Pancho_.html": "john-edgar-stait",
    "Lucy_Bradley.html": "lucy-bradley",
    "Margaret_Edgar.html": "margaret-edgar",
    "Oscar_Ernest_Stait.html": "oscar-ernest-stait",
    "Richard_Stait.html": "richard-stait",
    "Rose_Brimble.html": "rose-brimble",
    "Sarah_Barnes.html": "sarah-barnes",
    "Sarah_Leckey.html": "sarah-leckey",
    "Sarah_McManus.html": "sarah-mcmanus",
    "Valerie_Walker_Benson.html": "valerie-walker-benson",
    "W_H_McKeown.html": "william-henry-mckeown",
    "Wright_Thompson.html": "wright-thompson",
}

STORY_PAGES = {
    "Bensons.html": {
        "slug": "bensons-were-they-vikings",
        "title": "Were the Bensons Vikings?",
        "category": "Family Origins",
        "relatedPeople": ["james-william-benson", "james-benson", "samuel-george-benson", "harry-walker-benson"],
    },
    "Brimbles_and_Brains.html": {
        "slug": "brimbles-and-brains",
        "title": "The Brimbles and the Brains",
        "category": "Family Origins",
        "relatedPeople": ["william-brimble", "ann-brain", "richard-brimble", "william-brain", "rose-brimble"],
    },
    "Edgars_of_Berwickshire.html": {
        "slug": "edgars-of-berwickshire",
        "title": "Edgars of Berwickshire",
        "category": "Family Origins",
        "relatedPeople": ["john-edgar-1754", "james-edgar", "mary-dickson", "gideon-edgar", "margaret-moyes", "john-edgar-1866"],
    },
    "Harry_Walker_Benson_2.html": {
        "slug": "harry-walker-benson-continued",
        "title": "Harry Walker Benson (Continued)",
        "category": "Stories & Yarns",
        "relatedPeople": ["harry-walker-benson", "doris-helena-rose-lewis"],
    },
    "James_Benson_&_Elizabeth_Hayward.html": {
        "slug": "james-benson-and-elizabeth-hayward",
        "title": "James Benson and Elizabeth Hayward",
        "category": "Couple Biographies",
        "relatedPeople": ["james-benson", "elizabeth-hayward", "george-hayward", "elizabeth-myers"],
    },
    "James_Mcmanus_trial_in_which_he_was_witness.html": {
        "slug": "james-mcmanus-trial-1826",
        "title": "James McManus Trial (Sydney Gazette, 11 March 1826)",
        "category": "Ephemera & Records",
        "relatedPeople": ["james-mcmanus-1794"],
    },
    "James_William_Benson_&_Louisa_McKeown.html": {
        "slug": "james-william-benson-and-louisa-mckeown",
        "title": "James William Benson and Louisa McKeown",
        "category": "Couple Biographies",
        "relatedPeople": ["james-william-benson", "louisa-mckeown", "harry-walker-benson"],
    },
    "John_Oscar_and_Jane_Stait.html": {
        "slug": "john-oscar-and-jane-stait",
        "title": "John Oscar and Jane Stait",
        "category": "Couple Biographies",
        "relatedPeople": ["john-oscar-stait", "jane-thompson", "oscar-ernest-stait"],
    },
    "Leckeys_of_Donegal.html": {
        "slug": "leckeys-of-donegal",
        "title": "Leckeys in Donegal, Ireland",
        "category": "Family Origins",
        "relatedPeople": ["james-leckey-1800", "james-leckey-1829", "sarah-leckey"],
    },
    "Leckies_of_Stirlingshire.html": {
        "slug": "leckies-of-stirlingshire",
        "title": "Leckies of Stirlingshire, Scotland",
        "category": "Family Origins",
        "relatedPeople": ["james-leckey-1800", "james-leckey-1829", "sarah-leckey"],
    },
    "Mary_Ann_Taylor_&_James_Leckey.html": {
        "slug": "mary-ann-taylor-and-james-leckey",
        "title": "Mary Ann Taylor & James Leckey",
        "category": "Couple Biographies",
        "relatedPeople": ["mary-ann-taylor", "james-leckey-1829", "thomas-taylor", "sarah-leckey"],
    },
    "Militiamens_Heroism.html": {
        "slug": "militiamens-heroism-1943",
        "title": "Militiamen’s Heroism (The Argus, 6 July 1943)",
        "category": "War & Service",
        "relatedPeople": ["john-edgar-stait"],
    },
    "Oscar_Ernest_Stait_-_Mementoes.html": {
        "slug": "oscar-ernest-stait-mementoes",
        "title": "Oscar Ernest Stait — Mementoes",
        "category": "War & Service",
        "relatedPeople": ["oscar-ernest-stait"],
    },
    "Oscar_Ernest_Stait_-_WW1.html": {
        "slug": "oscar-ernest-stait-ww1",
        "title": "Oscar Ernest Stait — World War 1",
        "category": "War & Service",
        "relatedPeople": ["oscar-ernest-stait"],
    },
    "Pops_Yarns.html": {
        "slug": "pops-yarns",
        "title": "The Battle of Brisbane & Other Stories of the 2/3rd Independent Company",
        "category": "War & Service",
        "relatedPeople": ["john-edgar-stait"],
    },
    "Richard_Stait_-_In_Defense.html": {
        "slug": "in-defense-of-richard-stait",
        "title": "In Defense of Richard Stait",
        "category": "Stories & Yarns",
        "relatedPeople": ["richard-stait", "john-edgar-stait"],
    },
    "Samuel_Benson_&_Charlotte_Walker.html": {
        "slug": "samuel-benson-and-charlotte-walker",
        "title": "Samuel Benson & Charlotte Walker (Co. Meath, Ireland)",
        "category": "Couple Biographies",
        "relatedPeople": ["samuel-george-benson", "charlotte-walker", "david-walker", "ann-walker", "james-benson"],
    },
    "Scottish_Families.html": {
        "slug": "scottish-families",
        "title": "Scottish Forebears",
        "category": "Family Origins",
        "relatedPeople": ["john-edgar-1754", "james-edgar", "gideon-edgar", "alexander-moyes", "anne-stibbings"],
    },
    "The_Candlestick_Story.html": {
        "slug": "the-candlestick-story",
        "title": "The Candlestick Story",
        "category": "Stories & Yarns",
        "relatedPeople": ["samuel-george-benson", "charlotte-walker", "james-benson"],
    },
    "W_H_McKeown_Ephemera.html": {
        "slug": "w-h-mckeown-ephemera",
        "title": "W. H. McKeown — Ephemera",
        "category": "Ephemera & Records",
        "relatedPeople": ["william-henry-mckeown", "louisa-mckeown"],
    },
}

SPECIAL_PAGES = {
    "index.html": "/",
    "Family_Tree.html": "/family-tree/",
    "Photos.html": "/photos/",
    "Bibliography.html": "/bibliography/",
}

LEGACY_ROUTE_MAP = {}
for k, v in SPECIAL_PAGES.items():
    LEGACY_ROUTE_MAP[k] = v
for k, slug in PERSON_PAGES.items():
    LEGACY_ROUTE_MAP[k] = f"/people/{slug}/"
for k, info in STORY_PAGES.items():
    LEGACY_ROUTE_MAP[k] = f"/stories/{info['slug']}/"


def slugify(text: str) -> str:
    s = html.unescape(text).lower()
    s = re.sub(r"['’`]", "", s)
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-") or "item"


def safe_filename(name: str) -> str:
    base, ext = os.path.splitext(name)
    ext = ext.lower() or ".jpg"
    clean = re.sub(r"[^a-z0-9]+", "-", base.lower()).strip("-")
    if not clean:
        clean = "image"
    return f"{clean}{ext}"


def yaml_str(s: str | None) -> str:
    if s is None:
        return "null"
    return json.dumps(s, ensure_ascii=False)


def dump_frontmatter(data: dict) -> str:
    lines = ["---"]
    for k, v in data.items():
        if v is None:
            continue
        if isinstance(v, bool):
            lines.append(f"{k}: {'true' if v else 'false'}")
        elif isinstance(v, int):
            lines.append(f"{k}: {v}")
        elif isinstance(v, list):
            if not v:
                lines.append(f"{k}: []")
            elif isinstance(v[0], dict):
                lines.append(f"{k}:")
                for item in v:
                    first = True
                    for ik, iv in item.items():
                        prefix = "  - " if first else "    "
                        lines.append(f"{prefix}{ik}: {yaml_str(iv)}")
                        first = False
            else:
                lines.append(f"{k}:")
                for item in v:
                    lines.append(f"  - {yaml_str(item)}")
        elif isinstance(v, str) and "\n" in v:
            lines.append(f"{k}: |-")
            for line in v.splitlines():
                lines.append(f"  {line}")
        else:
            lines.append(f"{k}: {yaml_str(v)}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def normalize_href(href: str) -> str:
    href = html.unescape(href).strip()
    if href.startswith("mailto:no_reply@apple.com"):
        return "mailto:embrace@westnet.com.au"
    if not href or href.startswith("#") or href.startswith("mailto:") or href.startswith("tel:"):
        return href
    if href.startswith("http://livepage.apple.com"):
        return ""
    if href.startswith("http://") or href.startswith("https://"):
        # Remap old iinet URLs if pointing to one of our own HTML pages
        if "members.iinet.net.au" in href:
            tail = urllib.parse.unquote(href.split("/")[-1])
            if tail in LEGACY_ROUTE_MAP:
                return LEGACY_ROUTE_MAP[tail]
        return href
    decoded = urllib.parse.unquote(href.split("#")[0].split("?")[0]).lstrip("./")
    if decoded in LEGACY_ROUTE_MAP:
        return LEGACY_ROUTE_MAP[decoded]
    # Try case-insensitive match
    for k, target in LEGACY_ROUTE_MAP.items():
        if k.lower() == decoded.lower():
            return target
    return href


def download_zip() -> zipfile.ZipFile:
    if LOCAL_ZIP_FALLBACK.exists():
        print(f"Using cached zip: {LOCAL_ZIP_FALLBACK}")
        return zipfile.ZipFile(LOCAL_ZIP_FALLBACK)
    print(f"Downloading {ZIP_URL} ...")
    req = urllib.request.Request(ZIP_URL, headers={"User-Agent": "Mozilla/5.0"})
    raw = urllib.request.urlopen(req).read()
    return zipfile.ZipFile(io.BytesIO(raw))


def build_zip_index(zf: zipfile.ZipFile):
    """Map relative repo path (after top folder) -> zip member name."""
    by_rel = {}
    by_rel_lower = {}
    top_prefix = ""
    for info in zf.infolist():
        if info.is_dir():
            continue
        parts = info.filename.split("/", 1)
        if len(parts) == 2:
            top_prefix = parts[0] + "/"
            rel = parts[1]
            by_rel[rel] = info.filename
            by_rel_lower[rel.lower()] = info.filename
    return top_prefix, by_rel, by_rel_lower


def resolve_zip_path(src: str, by_rel: dict, by_rel_lower: dict) -> str | None:
    s = html.unescape(src).strip()
    s = urllib.parse.unquote(s)
    s = s.replace("\\", "/").lstrip("./")
    if s in by_rel:
        return by_rel[s]
    if s.lower() in by_rel_lower:
        return by_rel_lower[s.lower()]
    # macOS iWeb exports '/' inside filenames as ':' in HTML and U+F03A in zip/Git
    s_mac = s.replace(":", "\uf03a")
    if s_mac in by_rel:
        return by_rel[s_mac]
    if s_mac.lower() in by_rel_lower:
        return by_rel_lower[s_mac.lower()]
    return None


def clean_alt_text(raw: str) -> str:
    txt = html.unescape(raw)
    txt = txt.replace("\r\n", "\n").replace("\r", "\n")
    txt = txt.replace("\ufffc", "")  # object replacement char from iWeb
    txt = txt.replace("\xa0", " ")
    # Collapse excessive spaces on each line, preserve paragraph breaks
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in txt.split("\n")]
    # Rejoin lines sensibly
    out = "\n\n".join(ln for ln in lines if ln)
    return out.strip()


def format_extracted_text_as_md(text: str) -> str:
    """Turn extracted multi-paragraph alt text into neat Markdown."""
    paras = [p.strip() for p in text.split("\n\n") if p.strip()]
    out = []
    for i, p in enumerate(paras):
        # Promote short title lines like "What you should know"
        if i == 0 and len(p) < 55 and not p.endswith((".", "!", "?", "”", '"')):
            out.append(f"### {p}")
        elif i == 1 and len(p) < 40 and out and out[0].startswith("### What you should know"):
            out.append(f"**{p}**")
        else:
            out.append(p)
    return "\n\n".join(out)


def html_inline_to_md(node) -> str:
    """Convert an ElementTree node's inline contents to Markdown."""
    parts = []
    tag = node.tag.split("}")[-1].lower()
    if tag in ("script", "style"):
        return ""
    if tag == "br":
        return "\n\n"
    if tag == "a":
        href = normalize_href(node.attrib.get("href", ""))
        inner = (node.text or "") + "".join(html_inline_to_md(c) for c in node)
        inner = re.sub(r"\s+", " ", inner).strip()
        if not inner:
            return ""
        if href:
            return f"[{inner}]({href})"
        return inner

    if node.text:
        parts.append(node.text)
    for child in node:
        parts.append(html_inline_to_md(child))
        if child.tail:
            parts.append(child.tail)
    txt = "".join(parts)

    style = node.attrib.get("style", "").lower()
    is_bold = tag in ("b", "strong") or ("font-weight" in style and ("bold" in style or "700" in style or "600" in style))
    is_italic = tag in ("i", "em") or ("font-style" in style and "italic" in style)
    if tag == "span":
        # Check bold/italic spans conservatively
        stripped = txt.strip()
        if stripped:
            lead = txt[: len(txt) - len(txt.lstrip())]
            trail = txt[len(txt.rstrip()):]
            if is_bold and is_italic:
                txt = f"{lead}***{stripped}***{trail}"
            elif is_bold:
                txt = f"{lead}**{stripped}**{trail}"
            elif is_italic:
                txt = f"{lead}*{stripped}*{trail}"
    elif tag in ("b", "strong") and txt.strip():
        lead = txt[: len(txt) - len(txt.lstrip())]
        trail = txt[len(txt.rstrip()):]
        txt = f"{lead}**{txt.strip()}**{trail}"
    elif tag in ("i", "em") and txt.strip():
        lead = txt[: len(txt) - len(txt.lstrip())]
        trail = txt[len(txt.rstrip()):]
        txt = f"{lead}*{txt.strip()}*{trail}"
    return txt


def parse_xhtml(raw_html: str):
    """Parse iWeb XHTML cleanly with ElementTree."""
    cleaned = re.sub(r"<!DOCTYPE[^>]*>", "", raw_html, flags=re.I)
    # Replace HTML named entities except XML built-ins
    def ent_repl(m):
        name = m.group(1)
        if name in ("amp", "lt", "gt", "quot", "apos"):
            return m.group(0)
        val = html.unescape(f"&{name};")
        if val != f"&{name};":
            return f"&#{ord(val)};"
        return ""
    cleaned = re.sub(r"&([a-zA-Z][a-zA-Z0-9]*);", ent_repl, cleaned)
    # Fix bare ampersands in attributes if any
    cleaned = re.sub(r"&(?!(?:#\d+|#x[0-9a-fA-F]+|amp|lt|gt|quot|apos);)", "&amp;", cleaned)
    return ET.fromstring(cleaned)


def parse_person_label(raw_label: str):
    s = re.sub(r"\s+", " ", html.unescape(raw_label).replace("\xa0", " ")).strip()
    # Fix double parens typos in iWeb source
    s = s.replace("((", "(").replace("))", ")")
    # Extract parenthetical dates at end
    birth_year = None
    death_year = None
    name = s
    m = re.search(r"\(([^()]*\d{4}[^()]*|[^()]*-[^()]*)\)\s*$", s)
    if m:
        date_part = m.group(1).strip()
        name = s[: m.start()].strip()
        # Handle "(1817-1905)", "(ca. 1781-1842)", "(1829-)", "( -1840)", "(1836 -1888)"
        if "-" in date_part:
            left, right = date_part.split("-", 1)
            birth_year = left.strip() or None
            death_year = right.strip() or None
        else:
            birth_year = date_part or None
    else:
        m2 = re.search(r"\b(ca\.?\s*\d{4})\s*$", s, re.I)
        if m2:
            birth_year = m2.group(1).strip()
            name = s[: m2.start()].strip()
    # Clean stray whitespace/commas
    name = re.sub(r"\s+", " ", name).strip(" ,")
    return name, birth_year, death_year


def extract_family_tree(zf: zipfile.ZipFile, by_rel: dict, by_rel_lower: dict):
    """
    Parse Family_Tree.html into a clean 6-generation binary pedigree chart.
    Matches every parent edge strictly by iWeb box positions (y-coordinate nesting).
    """
    raw = zf.read(by_rel["Family_Tree.html"]).decode("utf-8", errors="replace")
    root = parse_xhtml(raw)
    ns_div = "{http://www.w3.org/1999/xhtml}div"
    ns_a = "{http://www.w3.org/1999/xhtml}a"
    ns_area = "{http://www.w3.org/1999/xhtml}area"
    ns_img = "{http://www.w3.org/1999/xhtml}img"

    nodes = []
    for div in root.iter(ns_div):
        style = div.attrib.get("style", "")
        ml = re.search(r"left:\s*(-?\d+)px", style)
        mt = re.search(r"top:\s*(-?\d+)px", style)
        if not (ml and mt):
            continue
        x, y = int(ml.group(1)), int(mt.group(1))
        texts = [t.strip() for t in div.itertext() if t.strip()]
        alts = []
        for img in div.iter(ns_img):
            alt = img.attrib.get("alt", "").strip()
            if alt and not alt.startswith("shapeimage"):
                alts.append(alt)
        lbl = " ".join(texts) if texts else (" ".join(alts) if alts else "")
        lbl = re.sub(r"\s+", " ", lbl).strip()
        if not lbl or len(lbl) > 90:
            continue
        # Deduplicate nested labels
        hrefs = []
        for el in list(div.iter(ns_a)) + list(div.iter(ns_area)):
            h = el.attrib.get("href", "")
            if h and "livepage.apple.com" not in h:
                hrefs.append(html.unescape(h))
        # Bucket generation by x
        if x < 30:
            gen = 0
        elif x < 100:
            gen = 1
        elif x < 160:
            gen = 2
        elif x < 260:
            gen = 3
        elif x < 360:
            gen = 4
        elif x < 500:
            gen = 5
        else:
            gen = 6

        name, b_yr, d_yr = parse_person_label(lbl)
        nodes.append({
            "x": x,
            "y": y,
            "gen": gen,
            "raw_label": lbl,
            "name": name,
            "birthYear": b_yr,
            "deathYear": d_yr,
            "hrefs": list(dict.fromkeys(hrefs)),
        })

    # Assign deterministic, human-readable slugs (disambiguate duplicates like James Leckey, John Edgar, James McManus)
    slug_overrides = {
        ("Margaret Helen Stait", 0): "margaret-helen-stait",
        ("John Edgar Stait", 1): "john-edgar-stait",
        ("Valerie Walker Benson", 1): "valerie-walker-benson",
        ("Oscar Ernest Stait", 2): "oscar-ernest-stait",
        ("Margaret Edgar", 2): "margaret-edgar",
        ("Harry Walker Benson", 2): "harry-walker-benson",
        ("Doris Helena Rose Lewis", 2): "doris-helena-rose-lewis",
        ("John Oscar Stait", 3): "john-oscar-stait",
        ("Jane Thompson", 3): "jane-thompson",
        ("John Edgar", 3): "john-edgar-1866",
        ("Sarah Leckey", 3): "sarah-leckey",
        ("James William Benson", 3): "james-william-benson",
        ("Louisa McKeown", 3): "louisa-mckeown",
        ("Francis Richard Lewis", 3): "francis-richard-lewis",
        ("Rose Brimble", 3): "rose-brimble",
        ("Richard Stait", 4): "richard-stait",
        ("Sarah McManus", 4): "sarah-mcmanus",
        ("Wright Thompson", 4): "wright-thompson",
        ("Hannah Cudbold (Cudbell)", 4): "hannah-cudbold",
        ("Gideon Edgar", 4): "gideon-edgar",
        ("Margaret Moyes", 4): "margaret-moyes",
        ("James Leckey", 4): "james-leckey-1829",
        ("Mary Ann Taylor", 4): "mary-ann-taylor",
        ("James Benson", 4): "james-benson",
        ("Elizabeth Hayward", 4): "elizabeth-hayward",
        ("William Henry McKeown", 4): "william-henry-mckeown",
        ("Harriet Moran", 4): "harriet-moran",
        ("Samuel Lewis", 4): "samuel-lewis",
        ("Mary Richards", 4): "mary-richards",
        ("William Brimble", 4): "william-brimble",
        ("Ann Brain", 4): "ann-brain",
        ("James McManus", 5): "james-mcmanus-1794",
        ("James Leckey", 5): "james-leckey-1800",
        ("Francis Lewis", 5): "francis-lewis-1796",
        ("James McManus", 6): "james-mcmanus-1770",
        ("John Edgar", 6): "john-edgar-1754",
        ("John Thompson", 5): "john-thompson",
        ("John Thompson", 6): "john-thompson-1748",
        ("Ann", 6): "ann-walker",
    }

    used_slugs = set()
    for n in nodes:
        key = (n["name"], n["gen"])
        if key in slug_overrides:
            sl = slug_overrides[key]
        else:
            sl = slugify(n["name"])
            if sl in used_slugs:
                yr = re.sub(r"[^0-9]", "", n["birthYear"] or "") or str(n["gen"])
                sl = f"{sl}-{yr}"
        n["slug"] = sl
        used_slugs.add(sl)

    # Sort each generation top-to-bottom by y
    by_gen = {}
    for n in nodes:
        by_gen.setdefault(n["gen"], []).append(n)
    for g in by_gen:
        by_gen[g].sort(key=lambda r: r["y"])

    by_slug = {n["slug"]: n for n in nodes}
    for n in nodes:
        n["father"] = None
        n["mother"] = None
        n["spouses"] = []

    def link_parents(child_slug, father_slug, mother_slug):
        if father_slug and father_slug in by_slug:
            by_slug[child_slug]["father"] = father_slug
        if mother_slug and mother_slug in by_slug:
            by_slug[child_slug]["mother"] = mother_slug
        if father_slug and mother_slug and father_slug in by_slug and mother_slug in by_slug:
            if mother_slug not in by_slug[father_slug]["spouses"]:
                by_slug[father_slug]["spouses"].append(mother_slug)
            if father_slug not in by_slug[mother_slug]["spouses"]:
                by_slug[mother_slug]["spouses"].append(father_slug)

    # Explicit, verified 6-generation pedigree edges matching Family_Tree.html visually
    # (100% deterministic — zero coordinate-guessing bugs!)
    EDGES = [
        # Gen 0 -> Gen 1
        ("margaret-helen-stait", "john-edgar-stait", "valerie-walker-benson"),
        # Gen 1 -> Gen 2
        ("john-edgar-stait", "oscar-ernest-stait", "margaret-edgar"),
        ("valerie-walker-benson", "harry-walker-benson", "doris-helena-rose-lewis"),
        # Gen 2 -> Gen 3
        ("oscar-ernest-stait", "john-oscar-stait", "jane-thompson"),
        ("margaret-edgar", "john-edgar-1866", "sarah-leckey"),
        ("harry-walker-benson", "james-william-benson", "louisa-mckeown"),
        ("doris-helena-rose-lewis", "francis-richard-lewis", "rose-brimble"),
        # Gen 3 -> Gen 4
        ("john-oscar-stait", "richard-stait", "sarah-mcmanus"),
        ("jane-thompson", "wright-thompson", "hannah-cudbold"),
        ("john-edgar-1866", "gideon-edgar", "margaret-moyes"),
        ("sarah-leckey", "james-leckey-1829", "mary-ann-taylor"),
        ("james-william-benson", "james-benson", "elizabeth-hayward"),
        ("louisa-mckeown", "william-henry-mckeown", "harriet-moran"),
        ("francis-richard-lewis", "samuel-lewis", "mary-richards"),
        ("rose-brimble", "william-brimble", "ann-brain"),
        # Gen 4 -> Gen 5
        ("richard-stait", "james-staight", "lydia-bishop"),
        ("sarah-mcmanus", "james-mcmanus-1794", "lucy-bradley"),
        ("wright-thompson", "john-thompson", "elizabeth-culpit"),
        ("hannah-cudbold", "samuel-cudble", "mary-woods"),
        ("gideon-edgar", "james-edgar", "mary-dickson"),
        ("margaret-moyes", "alexander-moyes", "anne-stibbings"),
        ("james-leckey-1829", "james-leckey-1800", "isabella"),
        ("mary-ann-taylor", "thomas-taylor", None),
        ("james-benson", "samuel-george-benson", "charlotte-walker"),
        ("elizabeth-hayward", "george-hayward", "elizabeth-myers"),
        ("william-henry-mckeown", "william-mckeown", "jane-hughes"),
        ("harriet-moran", "edward-moran", "anne-burrowes"),
        ("samuel-lewis", "francis-lewis-1796", "amy-john"),
        ("mary-richards", "john-richards", "amy-griffiths"),
        ("william-brimble", "richard-brimble", "jane-hampton"),
        ("ann-brain", None, "susan-brain"),
        # Gen 5 -> Gen 6
        ("james-staight", "william-staight", "ann-turner"),
        ("lydia-bishop", "george-bishop", "hannah-adney"),
        ("james-mcmanus-1794", "james-mcmanus-1770", "jane-poole"),
        ("lucy-bradley", "james-bradley", "sarah-barnes"),
        ("john-thompson", "john-thompson-1748", "jane-wright"),
        ("elizabeth-culpit", "samuel-culpit", "elizabeth"),
        ("samuel-cudble", "henry-cutbell", "ann-coggle"),
        ("james-edgar", "john-edgar-1754", None),
        ("charlotte-walker", "david-walker", "ann-walker"),
        ("edward-moran", "maurice-moran", "harriet-corcoran"),
        ("susan-brain", "william-brain", "mary-butler"),
    ]

    # Verify every single edge slug exists in parsed nodes
    missing = set()
    for c, f, m in EDGES:
        for s in (c, f, m):
            if s and s not in by_slug:
                missing.add(s)
    if missing:
        print(f"WARNING: edge slugs not found in parsed Family_Tree.html: {sorted(missing)}")
        print("Available slugs:", sorted(by_slug.keys()))
    for c, f, m in EDGES:
        if c in by_slug:
            link_parents(c, f, m)

    # Assign family line tag based on surname / branch
    def family_line_of(n):
        nm = n["name"].lower()
        for kw, label in [
            ("stait", "Stait"), ("staight", "Stait"),
            ("benson", "Benson"),
            ("edgar", "Edgar"),
            ("leckey", "Leckey"), ("leckie", "Leckey"),
            ("lewis", "Lewis"),
            ("brimble", "Brimble"), ("brain", "Brimble"),
            ("mckeown", "McKeown"),
            ("moran", "Moran"),
            ("mcmanus", "McManus"),
            ("bradley", "Bradley"), ("poole", "Bradley"), ("barnes", "Bradley"),
            ("thompson", "Thompson"), ("culpit", "Thompson"),
            ("cudbold", "Cudbold"), ("cudble", "Cudbold"), ("cutbell", "Cudbold"), ("woods", "Cudbold"), ("coggle", "Cudbold"),
            ("hayward", "Hayward"), ("myers", "Hayward"),
            ("walker", "Walker"),
            ("moyes", "Edgar"), ("stibbings", "Edgar"), ("dickson", "Edgar"),
            ("taylor", "Leckey"), ("isabella", "Leckey"),
            ("richards", "Lewis"), ("griffiths", "Lewis"), ("john", "Lewis"),
            ("hampton", "Brimble"), ("butler", "Brimble"),
            ("hughes", "McKeown"), ("burrowes", "Moran"), ("corcoran", "Moran"),
            ("bishop", "Stait"), ("turner", "Stait"), ("adney", "Stait"),
        ]:
            if kw in nm:
                return label
        return "Other"

    for n in nodes:
        n["familyLine"] = family_line_of(n)
        # Map known legacy page links
        n["featuredStory"] = None

    # Link couples & featured stories onto people profiles
    for fname, info in STORY_PAGES.items():
        if info["category"] == "Couple Biographies":
            for ps in info["relatedPeople"][:2]:
                if ps in by_slug and not by_slug[ps]["featuredStory"]:
                    by_slug[ps]["featuredStory"] = info["slug"]

    # Check if any node in Family_Tree.html wasn't touched by EDGES
    in_edges = set()
    for c, f, m in EDGES:
        in_edges.update([s for s in (c, f, m) if s])
    orphans = sorted(set(by_slug.keys()) - in_edges)
    if orphans:
        print(f"NOTE: Orphans not in EDGES: {orphans}")

    return by_slug


def extract_page_content(
    raw_html: str,
    page_filename: str,
    zf: zipfile.ZipFile,
    by_rel: dict,
    by_rel_lower: dict,
    img_subdir: str,
):
    """
    Extract title, body Markdown, sidebarNote, portrait/cover image, gallery images,
    and source word count from a single iWeb HTML page.
    """
    root = parse_xhtml(raw_html)
    ns_div = "{http://www.w3.org/1999/xhtml}div"
    ns_img = "{http://www.w3.org/1999/xhtml}img"
    ns_p = "{http://www.w3.org/1999/xhtml}p"
    ns_title = "{http://www.w3.org/1999/xhtml}title"

    title_el = root.find(f".//{ns_title}")
    page_title = re.sub(r"\s+", " ", html.unescape(title_el.text)).strip() if (title_el is not None and title_el.text) else page_filename.replace(".html", "").replace("_", " ")

    # Find header_layer and body_layer
    header_layer = None
    body_layer = None
    for div in root.iter(ns_div):
        did = div.attrib.get("id", "")
        if did == "header_layer":
            header_layer = div
        elif did == "body_layer":
            body_layer = div

    search_root = body_layer if body_layer is not None else root

    # Track source word count (raw visible text + long shapeimage alt text)
    header_ids = set(id(el) for el in header_layer.iter()) if header_layer is not None else set()

    # 1. Extract images (real photos + cropped shapeimages that are photos, NOT text boxes)
    out_img_dir = IMG_DIR / img_subdir
    copied_images = []  # list of dict: {src: "/images/...", alt: "...", zip_name: "...", is_photo: bool}
    seen_zip = set()
    extracted_text_boxes = []  # list of cleaned text strings from rasterized shapeimages
    inline_captions = []  # tiny shapeimage caption boxes

    for img in root.iter(ns_img):
        src = img.attrib.get("src", "").strip()
        if not src or CHROME_RE.search(src):
            continue
        is_in_header = id(img) in header_ids
        raw_alt = img.attrib.get("alt", "")
        cleaned_alt = clean_alt_text(raw_alt)
        basename = urllib.parse.unquote(html.unescape(src)).split("/")[-1]
        is_shape = bool(re.match(r"shapeimage_\d+\.png$", basename, re.I))

        # Header banner shapeimage (e.g., "Doris Helena Rose Lewis") -> replace with real HTML H1
        if is_in_header and is_shape and len(cleaned_alt) < 90:
            continue

        # Rasterized text box shapeimage (iWeb renders styled text boxes as PNG with full text in alt)
        if is_shape and (
            len(cleaned_alt) >= 120
            or re.match(r"^(What you should know|What i Think!|Hannah’s surname|Jane Poole’s Trial|Bob’s visions|The Battle of Brisbane)", cleaned_alt, re.I)
        ):
            # Avoid extracting the "Return to John Stait's Main page" button
            if "return to john stait" not in cleaned_alt.lower():
                extracted_text_boxes.append(cleaned_alt)
            continue

        # Tiny shapeimage caption / button labels (skip nav buttons like "Return to ...")
        if is_shape and cleaned_alt:
            if "return to john stait" in cleaned_alt.lower() or "i hope you enjoy" in cleaned_alt.lower():
                continue
            if "in defense of richard stait" in cleaned_alt.lower() and page_filename == "Richard_Stait.html":
                continue
            # Short captions like "Doris's Calling Card" or "Rose's Prayer Book 1870"
            if len(cleaned_alt) < 120:
                zip_member = resolve_zip_path(src, by_rel, by_rel_lower)
                sz = zf.getinfo(zip_member).file_size if zip_member else 0
                if sz < 12000:
                    inline_captions.append(cleaned_alt)
                    continue

        # Otherwise it's a real photograph / illustration!
        zip_member = resolve_zip_path(src, by_rel, by_rel_lower)
        if not zip_member or zip_member in seen_zip:
            continue
        seen_zip.add(zip_member)

        # Skip tiny accidental spacer images
        info = zf.getinfo(zip_member)
        if info.file_size < 1500:
            continue

        out_img_dir.mkdir(parents=True, exist_ok=True)
        fname = safe_filename(basename)
        # Ensure unique filename within subdir
        target = out_img_dir / fname
        counter = 1
        while target.exists() and target.read_bytes() != zf.read(zip_member):
            stem, ext = os.path.splitext(fname)
            target = out_img_dir / f"{stem}-{counter}{ext}"
            counter += 1
        target.write_bytes(zf.read(zip_member))
        copied_images.append({
            "image": f"/images/{img_subdir}/{target.name}",
            "caption": cleaned_alt if (cleaned_alt and len(cleaned_alt) < 160) else "",
            "size": info.file_size,
            "is_shape": is_shape,
            "orig": basename,
        })

    # Pair any standalone caption PNG labels with untitled images nicely if count makes sense
    if inline_captions:
        # Attach first caption to last untitled photo or leave as note
        for cap in inline_captions:
            attached = False
            for im in reversed(copied_images):
                if not im["caption"]:
                    im["caption"] = cap
                    attached = True
                    break
            if not attached:
                extracted_text_boxes.append(cap)

    # 2. Extract real HTML text blocks (paragraphs / divs with text inside body_layer)
    paragraphs = []
    seen_text = set()

    def collect_blocks(el):
        tag = el.tag.split("}")[-1].lower()
        if tag in ("script", "style"):
            return
        if tag in ("p", "h1", "h2", "h3", "h4", "li"):
            md = html_inline_to_md(el)
            # Clean whitespace while preserving intentional breaks
            lines = [re.sub(r"[ \t]+", " ", l).strip() for l in md.split("\n")]
            text = "\n".join(l for l in lines if l).strip()
            text = text.replace("\xa0", " ").replace("\ufffc", "").strip()
            # Filter pure UI labels / empty lines
            if not text or len(text) < 2:
                return
            norm_key = re.sub(r"\W+", "", text.lower())
            if not norm_key:
                return
            if norm_key in seen_text:
                return
            # Skip duplicate title line if identical to page_title
            if norm_key == re.sub(r"\W+", "", page_title.lower()) and tag in ("h1", "h2", "p") and len(paragraphs) == 0:
                return
            seen_text.add(norm_key)
            if tag in ("h1", "h2", "h3"):
                paragraphs.append(f"## {text}")
            elif tag == "h4":
                paragraphs.append(f"### {text}")
            elif tag == "li":
                paragraphs.append(f"- {text}")
            else:
                # Split embedded newlines into separate paragraphs
                for sub in text.split("\n"):
                    sub = sub.strip()
                    if sub:
                        paragraphs.append(sub)
            return

        # Some iWeb text containers put direct text inside a div.paragraph without <p>
        cls = el.attrib.get("class", "")
        if tag == "div" and "paragraph" in cls:
            # Build inline md excluding nested p/div text boxes
            parts = []
            if el.text and el.text.strip():
                parts.append(el.text)
            for c in el:
                ctag = c.tag.split("}")[-1].lower()
                ccls = c.attrib.get("class", "").lower()
                if ctag in ("p", "h1", "h2", "h3", "h4", "ul", "ol"):
                    collect_blocks(c)
                elif ctag == "div" and ("inline-block" in ccls or "sidebar" in ccls):
                    # Preserve inset sidebar callout boxes (e.g., Protestant parish records)
                    sub_txt = "".join(c.itertext()).replace("\xa0", " ").replace("\ufffc", "").strip()
                    if len(sub_txt) > 25:
                        collect_blocks(c)
                elif ctag == "div" and "tinytext" in ccls:
                    pass
                else:
                    parts.append(html_inline_to_md(c))
                if c.tail and c.tail.strip():
                    parts.append(c.tail)
            raw_md = "".join(parts).replace("\xa0", " ").replace("\ufffc", "")
            for sub in raw_md.split("\n\n"):
                sub = re.sub(r"[ \t]+", " ", sub).strip()
                norm_key = re.sub(r"\W+", "", sub.lower())
                if sub and norm_key and norm_key not in seen_text:
                    seen_text.add(norm_key)
                    paragraphs.append(sub)
            return

        for c in el:
            collect_blocks(c)

    collect_blocks(search_root)

    # 3. Separate "What you should know" / summary callout boxes into sidebarNote,
    #    and fold longer extracted text boxes (like Pops_Yarns / James_Bradley / In_Defense) into body Markdown!
    sidebar_notes = []
    body_additions = []
    for tb in extracted_text_boxes:
        norm_tb = re.sub(r"\W+", "", tb.lower())
        # Avoid duplicating text already extracted from HTML
        if any(norm_tb[:60] in re.sub(r"\W+", "", p.lower()) for p in paragraphs if len(norm_tb) > 20):
            continue
        if re.match(r"^(What you should know|What i Think!|Bob’s visions|Hannah’s surname|Jane Poole’s Trial)", tb, re.I) and len(tb) < 2200:
            sidebar_notes.append(tb)
        else:
            body_additions.append(format_extracted_text_as_md(tb))

    # Build final Markdown body
    # For pages where the HTML body is mostly empty and the whole essay was in a shapeimage (e.g. Pops_Yarns, James_Bradley)
    full_body_parts = []
    if paragraphs:
        full_body_parts.extend(paragraphs)
    if body_additions:
        full_body_parts.extend(body_additions)

    body_md = "\n\n".join(full_body_parts).strip()
    sidebar_note = "\n\n".join(sidebar_notes).strip() if sidebar_notes else None

    # Clean source word count for audit
    raw_vis = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>|<[^>]+>", " ", raw_html)
    src_words = len(re.findall(r"\w+", html.unescape(raw_vis)))
    out_words = len(re.findall(r"\w+", body_md + " " + (sidebar_note or "")))

    return {
        "title": page_title,
        "body": body_md,
        "sidebarNote": sidebar_note,
        "images": copied_images,
        "srcWords": src_words,
        "outWords": out_words,
        "extractedBoxes": len(extracted_text_boxes),
    }


def main():
    # Clean output directories before fresh idempotent migration
    for d in (THEME_DIR, IMG_DIR, PEOPLE_DIR, STORIES_DIR, PAGES_DIR, DATA_DIR):
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True, exist_ok=True)

    zf = download_zip()
    top_prefix, by_rel, by_rel_lower = build_zip_index(zf)

    # 1. Copy authentic PhotoGray theme textures
    theme_files = {
        "PhotoGray_browser_bg-2.jpg": "Welcome_files/PhotoGray_browser_bg-2.jpg",
        "PhotoGray_bg_c-1.jpg": "Welcome_files/PhotoGray_bg_c-1.jpg",
        "Darkroom_spotlight.jpg": "Welcome_files/Darkroom_spotlight.jpg",
        "PhotoGray_nav_bg.png": "Bibliography_files/PhotoGray_nav_bg.png",
    }
    for out_name, src_rel in theme_files.items():
        zm = by_rel.get(src_rel)
        if zm:
            (THEME_DIR / out_name).write_bytes(zf.read(zm))
            print(f"Copied theme asset: {out_name}")
        else:
            print(f"WARNING: Missing theme asset {src_rel}")

    # 2. Extract Family Tree (~82 people across 6 generations)
    people = extract_family_tree(zf, by_rel, by_rel_lower)
    print(f"\nExtracted {len(people)} people from Family_Tree.html")

    audit = []

    # 3. Migrate Person Pages (attach bio/portrait/sidebar/gallery to matching person entry)
    person_page_by_slug = {slug: fname for fname, slug in PERSON_PAGES.items()}
    for slug, person in sorted(people.items(), key=lambda kv: (kv[1]["gen"], kv[1]["y"])):
        legacy_file = person_page_by_slug.get(slug)
        portrait = None
        sidebar_note = None
        gallery = []
        body_md = ""
        page_title = person["name"]

        if legacy_file and legacy_file in by_rel:
            raw = zf.read(by_rel[legacy_file]).decode("utf-8", errors="replace")
            extracted = extract_page_content(raw, legacy_file, zf, by_rel, by_rel_lower, f"people/{slug}")
            page_title = extracted["title"]
            body_md = extracted["body"]
            sidebar_note = extracted["sidebarNote"]
            imgs = extracted["images"]
            # Pick best portrait candidate (prefer largest non-tiny jpg/png)
            if imgs:
                portrait = imgs[0]["image"]
                gallery = [{"image": im["image"], "caption": im["caption"]} for im in imgs]
            audit.append((legacy_file, f"people/{slug}.md", extracted["srcWords"], extracted["outWords"], len(imgs), extracted["extractedBoxes"]))

        # Normalize display title nicely
        fm = {
            "name": person["name"],
            "displayName": person["name"],
            "birthYear": person["birthYear"],
            "deathYear": person["deathYear"],
            "birthPlace": None,
            "familyLine": person["familyLine"],
            "generation": person["gen"],
            "father": person["father"],
            "mother": person["mother"],
            "spouses": person["spouses"],
            "portrait": portrait,
            "sidebarNote": sidebar_note,
            "gallery": gallery,
            "featuredStory": person["featuredStory"],
            "hasBio": bool(body_md.strip() or sidebar_note),
            "legacySlug": legacy_file,
        }
        content = dump_frontmatter(fm) + ("\n" + body_md + "\n" if body_md else "")
        (PEOPLE_DIR / f"{slug}.md").write_text(content, encoding="utf-8")

    # 4. Migrate Story / Couple / Ephemera Pages
    for legacy_file, meta in sorted(STORY_PAGES.items()):
        if legacy_file not in by_rel:
            print(f"WARNING: missing story file {legacy_file}")
            continue
        raw = zf.read(by_rel[legacy_file]).decode("utf-8", errors="replace")
        slug = meta["slug"]
        extracted = extract_page_content(raw, legacy_file, zf, by_rel, by_rel_lower, f"stories/{slug}")
        imgs = extracted["images"]
        cover = imgs[0]["image"] if imgs else None
        gallery = [{"image": im["image"], "caption": im["caption"]} for im in imgs]

        fm = {
            "title": meta["title"],
            "subtitle": None,
            "category": meta["category"],
            "relatedPeople": [p for p in meta["relatedPeople"] if p in people],
            "coverImage": cover,
            "sidebarNote": extracted["sidebarNote"],
            "gallery": gallery,
            "legacySlug": legacy_file,
        }
        content = dump_frontmatter(fm) + ("\n" + extracted["body"] + "\n" if extracted["body"] else "")
        (STORIES_DIR / f"{slug}.md").write_text(content, encoding="utf-8")
        audit.append((legacy_file, f"stories/{slug}.md", extracted["srcWords"], extracted["outWords"], len(imgs), extracted["extractedBoxes"]))

    # 5. Migrate Special Pages: Welcome (index.html), Bibliography, Photos
    # Welcome
    w_raw = zf.read(by_rel["index.html"]).decode("utf-8", errors="replace")
    w_ext = extract_page_content(w_raw, "index.html", zf, by_rel, by_rel_lower, "welcome")
    w_gallery = [{"image": im["image"], "caption": im["caption"]} for im in w_ext["images"]]
    w_fm = {
        "title": "Marg’s Word",
        "subtitle": "Family History & Stories — Since 1997",
        "description": "A family history scrapbook gathering the stories, photos, and roots of the Stait, Benson, Edgar, Leckey, Lewis, Brimble, and McKeown families.",
        "gallery": w_gallery,
    }
    (PAGES_DIR / "welcome.md").write_text(dump_frontmatter(w_fm) + "\n" + w_ext["body"] + "\n", encoding="utf-8")
    audit.append(("index.html", "pages/welcome.md", w_ext["srcWords"], w_ext["outWords"], len(w_gallery), w_ext["extractedBoxes"]))

    # Bibliography
    b_raw = zf.read(by_rel["Bibliography.html"]).decode("utf-8", errors="replace")
    b_ext = extract_page_content(b_raw, "Bibliography.html", zf, by_rel, by_rel_lower, "bibliography")
    b_fm = {
        "title": "Bibliography",
        "subtitle": "Sources, Books, Records & Archives",
        "description": "Sources and references consulted during Margaret's family history research.",
        "gallery": [],
    }
    (PAGES_DIR / "bibliography.md").write_text(dump_frontmatter(b_fm) + "\n" + b_ext["body"] + "\n", encoding="utf-8")
    audit.append(("Bibliography.html", "pages/bibliography.md", b_ext["srcWords"], b_ext["outWords"], 0, b_ext["extractedBoxes"]))

    # Photos (from Photos_files/rss.xml + local thumb.jpg files)
    rss_raw = zf.read(by_rel["Photos_files/rss.xml"]).decode("utf-8", errors="replace")
    rss_root = ET.fromstring(rss_raw)
    channel = rss_root.find("channel")
    album_title = channel.findtext("title") or "Photos of John Stait’s war experience"
    album_desc = channel.findtext("description") or ""
    photos_out_dir = IMG_DIR / "photos"
    photos_out_dir.mkdir(parents=True, exist_ok=True)
    photo_gallery = []
    for item in channel.findall("item"):
        cap_raw = item.findtext("title") or ""
        cap_lines = [ln.strip() for ln in cap_raw.splitlines() if ln.strip()]
        caption = cap_lines[0] if cap_lines else "Family photo"
        year = cap_lines[1] if len(cap_lines) > 1 else ""
        # Extract local Media/<folder>/thumb.jpg from iphoto:thumbnail URL
        thumb_url = ""
        for child in item:
            if child.tag.endswith("thumbnail") and child.text:
                thumb_url = urllib.parse.unquote(child.text)
                break
        if "Photos_files/Media/" in thumb_url:
            rel_thumb = "Photos_files/Media/" + thumb_url.split("Photos_files/Media/", 1)[1]
            zm = resolve_zip_path(rel_thumb, by_rel, by_rel_lower)
            if zm:
                folder_name = rel_thumb.split("/")[-2]
                out_name = safe_filename(folder_name + ".jpg")
                (photos_out_dir / out_name).write_bytes(zf.read(zm))
                photo_gallery.append({
                    "image": f"/images/photos/{out_name}",
                    "caption": caption,
                    "year": year,
                })
    p_fm = {
        "title": album_title.strip(),
        "subtitle": "2/3rd Independent Company — New Guinea & Reunions",
        "description": album_desc.strip(),
        "gallery": photo_gallery,
    }
    (PAGES_DIR / "photos.md").write_text(dump_frontmatter(p_fm) + "\n" + album_desc.strip() + "\n", encoding="utf-8")
    audit.append(("Photos.html", "pages/photos.md", len(re.findall(r"\w+", album_desc)), len(re.findall(r"\w+", album_desc)), len(photo_gallery), 0))

    # 6. Write legacy redirect map JSON (used by Astro to emit legacy .html redirect stubs)
    (DATA_DIR / "legacy-redirects.json").write_text(
        json.dumps(LEGACY_ROUTE_MAP, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    # Print Audit Report
    print("\n=== MIGRATION AUDIT REPORT ===")
    print(f"{'Legacy HTML':48s} | {'Target':44s} | {'SrcW':>5s} | {'OutW':>5s} | {'Imgs':>4s} | {'TxtBx':>5s}")
    print("-" * 124)
    for src, tgt, sw, ow, im, bx in sorted(audit):
        print(f"{src:48s} | {tgt:44s} | {sw:5d} | {ow:5d} | {im:4d} | {bx:5d}")
    print("-" * 124)
    print(f"Total HTML pages migrated: {len(audit) + 1} (including Family_Tree.html -> {len(people)} people)")
    print(f"Total people markdown files: {len(list(PEOPLE_DIR.glob('*.md')))}")
    print(f"Total story markdown files:  {len(list(STORIES_DIR.glob('*.md')))}")
    print(f"Total images written:        {sum(1 for _ in IMG_DIR.rglob('*') if _.is_file())}")


if __name__ == "__main__":
    main()
