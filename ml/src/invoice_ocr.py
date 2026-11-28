"""Masroof Invoice OCR extraction service.

Ported from ml/notebooks/invoice_ocr.ipynb (latest tested version).
Keep original images private: this module processes in memory and does not log OCR text.

Concurrency: one OCR scan at a time PER PROCESS; others receive OCRBusyError.
For a global limit across instances/processes use a dedicated job queue, not this lock.
"""

from __future__ import annotations

import os
import re
import threading
import time
import unicodedata
from datetime import datetime
from decimal import Decimal, InvalidOperation
from difflib import SequenceMatcher
from pathlib import Path

import cv2
import numpy as np

MAX_FILE_SIZE = 5 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
SUPPORTED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".jfif", ".webp"}

_reader = None
_reader_init_lock = threading.Lock()
_scan_slot = threading.BoundedSemaphore(value=1)


class OCRBusyError(RuntimeError):
    """OCR worker is already occupied; retry this scan later (HTTP 429 or 503)."""


class OCRInputError(ValueError):
    """Invalid, unsupported or excessively large invoice image."""


def get_reader():
    """Initialize Arabic/English CPU EasyOCR once *per worker process*.

    In production, the model files should already be cached on the server.
    To fetch them on the development machine for the first time only, set
    MASROOF_OCR_ALLOW_DOWNLOAD=1. Otherwise no network download is attempted.
    """
    global _reader
    if _reader is None:
        with _reader_init_lock:
            if _reader is None:
                try:
                    import torch
                    import easyocr
                except (ImportError, OSError) as error:
                    raise RuntimeError(
                        "OCR dependencies could not load. In the API Python environment, "
                        "install CPU PyTorch/torchvision, easyocr and opencv-python-headless. "
                        f"Details: {error}"
                    ) from error
                torch.set_num_threads(min(4, os.cpu_count() or 1))
                cv2.setNumThreads(2)
                allow_download = os.getenv("MASROOF_OCR_ALLOW_DOWNLOAD", "0") == "1"
                _reader = easyocr.Reader(
                    ["ar", "en"], gpu=False, download_enabled=allow_download
                )
    return _reader


def warmup_ocr():
    """Call on API startup to verify packages + cached model weights and preload once."""
    get_reader()


def load_image(source):
    """Load an image from bytes or a filesystem path; does not write it to disk."""
    if isinstance(source, (bytes, bytearray, memoryview)):
        data = bytes(source)
    elif isinstance(source, (str, os.PathLike)):
        path = Path(source)
        if path.suffix.lower() not in SUPPORTED_EXTENSIONS:
            raise OCRInputError("Only JPG, PNG, JFIF, and WEBP images are supported")
        if not path.is_file():
            raise OCRInputError(f"Invoice image not found: {path}")
        if path.stat().st_size > MAX_FILE_SIZE:
            raise OCRInputError("Invoice image is larger than 5 MB")
        data = path.read_bytes()
    else:
        raise OCRInputError("source must be image bytes or a file path")

    if not data or len(data) > MAX_FILE_SIZE:
        raise OCRInputError("Invoice image must be nonempty and at most 5 MB")

    image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise OCRInputError("File is not a supported or valid image")
    if image.shape[0] * image.shape[1] > MAX_IMAGE_PIXELS:
        raise OCRInputError("Image resolution is too large")
    return image


def resize_bound(image, maximum=1800, enlarge=False):
    h, w = image.shape[:2]
    scale = min(maximum / max(h, w), 1.6 if enlarge else 1.0)
    if abs(scale - 1) < 0.01:
        return image.copy()
    interpolation = cv2.INTER_CUBIC if scale > 1 else cv2.INTER_AREA
    return cv2.resize(image, None, fx=scale, fy=scale, interpolation=interpolation)

def enhanced_variant(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    contrast = float(np.std(gray))
    sharpness = cv2.Laplacian(gray, cv2.CV_64F).var()
    saturation = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)[:, :, 1].mean()
    if saturation < 8 and contrast > 45 and sharpness > 120:
        processed = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                          cv2.THRESH_BINARY, 31, 13)
        name = "adaptive"
    else:
        processed = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
        name = "clahe"
    # Denoise only when high-frequency noise is substantial.
    if sharpness > 2500:
        processed = cv2.medianBlur(processed, 3)
        name += "+median"
    return name, resize_bound(processed, maximum=2000, enlarge=True)


def detect(image, original_shape, offset=(0, 0), source_shape=None):
    h, w = image.shape[:2]
    sh, sw = source_shape or original_shape[:2]
    sx, sy = sw / w, sh / h
    records = []
    for box, text, confidence in get_reader().readtext(
        image, detail=1, paragraph=False, workers=0, batch_size=1
    ):
        points = np.asarray(box, dtype=float)
        points[:, 0] = points[:, 0] * sx + offset[0]
        points[:, 1] = points[:, 1] * sy + offset[1]
        x1, y1 = points.min(axis=0)
        x2, y2 = points.max(axis=0)
        records.append(dict(text=text, confidence=float(confidence),
                            x1=float(x1), y1=float(y1), x2=float(x2), y2=float(y2),
                            cx=float((x1+x2)/2), cy=float((y1+y2)/2),
                            height=float(y2-y1), box=points.tolist()))
    return records

def grouped_rows(records):
    rows = []
    for record in sorted(records, key=lambda r: r["cy"]):
        row = next((row for row in rows
                    if abs(np.mean([r["cy"] for r in row])-record["cy"])
                    < 0.48 * max(record["height"], np.median([r["height"] for r in row]))), None)
        if row is None:
            rows.append([record])
        else:
            row.append(record)
    return rows

def row_text(row):
    # Arabic words read right-to-left; complete EasyOCR boxes stay intact.
    arabic = sum(bool(re.search(r"[\u0600-\u06ff]", r["text"])) for r in row)
    return " ".join(r["text"] for r in sorted(row, key=lambda r: r["x1"],
                                             reverse=arabic > len(row)/2))


DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")

def normalize(text):
    text = unicodedata.normalize("NFKC", text).translate(DIGITS)
    text = text.replace("٫", ".").replace("٬", ",").replace("،", ",")
    text = re.sub(r"(?<=\d)\s*([.,/:\-])\s*(?=\d)", r"\1", text)
    return re.sub(r"\s+", " ", text).strip()

def label_text(text):
    text = normalize(text).lower()
    text = re.sub("[أإآ]", "ا", text).replace("ى", "ي").replace("ـ", "")
    return re.sub(r"[\u064b-\u065f]", "", text)

# Rule-based expense categories from the Masroof Add Expense form.
# This is a suggestion only; the employee must confirm the category.
CATEGORY_RULES = {
    "Food": [
        "مطعم", "مخبز", "بقالة", "اسواق", "سوبرماركت", "قهوة", "كافيه",
        "مياه", "مواد غذائية", "restaurant", "cafe", "coffee", "bakery",
        "supermarket", "grocery", "groceries", "market", "markets", "food", "water",
    ],
    "Travel": [
        "طيران", "رحلة جوية", "تذكرة طيران", "فندق", "اقامة فندقية",
        "flight", "airline", "air ticket", "hotel", "lodging", "boarding pass",
    ],
    "Transportation": [
        "تاكسي", "سيارة اجرة", "بنزين", "وقود", "مواقف", "شحن", "نقل بضائع",
        "taxi", "uber", "careem", "fuel", "petrol", "gas station",
        "parking", "shipping", "freight", "courier",
    ],
    "Office Supplies": [
        "قرطاسية", "مكتبة", "ورق", "اقلام", "حبر طابعة", "طابعة",
        "stationery", "bookstore", "office supplies", "printer", "paper",
        "pens", "toner", "ink cartridge",
    ],
    "IT & Telecom": [
        "انترنت", "اتصالات", "شريحة اتصال", "برمجيات", "استضافة", "اشتراك سحابي",
        "internet", "telecom", "mobile plan", "sim card", "software",
        "cloud hosting", "domain registration", "web hosting",
    ],
    "Equipment & Maintenance": [
        "صيانة", "تصليح", "اصلاح", "معدات", "قطع غيار", "ادوات",
        "maintenance", "repair", "equipment", "spare parts", "hardware tools",
        "power tools",
    ],
}


def _category_keyword_found(text, keyword):
    keyword = label_text(keyword)
    # Partial Arabic word matching tolerates prefixes such as ال / و.
    if re.search(r"[\u0600-\u06ff]", keyword):
        return keyword in text
    # Avoid accidental English matches inside unrelated words or domains.
    return bool(re.search(r"(?<![a-z])" + re.escape(keyword) + r"(?![a-z])", text))


def predict_category(merchant_name, ocr_text):
    """Suggest one of Masroof's six categories using only OCR evidence.

    A merchant match carries more weight than a body match. Confidence is a
    heuristic label, NOT a calibrated probability. Returns None if unsupported
    or if the two top categories have equal scores.
    """
    merchant = label_text(merchant_name or "")
    body = label_text(ocr_text or "")
    scores = {}
    for category, keywords in CATEGORY_RULES.items():
        merchant_hits = sum(_category_keyword_found(merchant, k) for k in keywords)
        body_hits = sum(_category_keyword_found(body, k) for k in keywords)
        scores[category] = 3 * merchant_hits + body_hits

    ranked = sorted(scores.items(), key=lambda item: item[1], reverse=True)
    best, runner_up = ranked[0], ranked[1]
    if best[1] == 0 or best[1] == runner_up[1]:
        return {"category": None, "confidence": "Not Found"}
    confidence = "Medium" if best[1] >= 3 and best[1] - runner_up[1] >= 2 else "Low"
    return {"category": best[0], "confidence": confidence}


def field(value=None, score=0, ocr=0, evidence=""):
    confidence = ("Not Found" if value is None else
                  "High" if score >= 4 and ocr >= .65 else
                  "Medium" if score >= 2.5 and ocr >= .25 else "Low")
    return dict(value=value, score=float(score), ocr=float(ocr),
                confidence=confidence, evidence=evidence)


# Two-digit years: 00-69 -> 2000-2069; 70-99 -> 1970-1999.
# Year-last dates use day/month order. Dots/commas are repaired only
# inside date candidates, never by changing the money normalization.
DATE_RE = re.compile(
    r"(?<![\w.,/\-])(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|"
    r"\d{1,2}[-/]\d{1,2}[-/]\d{4}|"
    r"\d{1,2}[.,]\d{1,2}[.,]\d{2}(?:\d{2})?)(?![\d.,/\-])")
DATE_LABEL = re.compile(r"invoice date|printed at|\bdate\b|تاريخ الفاتوره|تاريخ الفاتورة|التاريخ")
DATE_OTHER_ID = re.compile(r"\b(?:phone|tel|vat|invoice\s*(?:no|id)|receipt\s*no)\b|هاتف|رقم\s*(?:الفاتورة|ضريبي)")

def date_values(text):
    clean = normalize(text)
    if DATE_OTHER_ID.search(label_text(clean)) and not DATE_LABEL.search(label_text(clean)):
        return []
    values = []
    for match in DATE_RE.finditer(clean):
        candidate = match.group()
        parts = re.split(r"[-/.,]", candidate)
        if len(parts[0]) == 4:
            year, month, day = map(int, parts)
        else:
            day, month, year = map(int, parts)
            if len(parts[2]) == 2:
                year += 2000 if year <= 69 else 1900
        try:
            date = datetime(year, month, day)
            if 1900 <= date.year <= 2100:
                values.append(date.strftime("%Y-%m-%d"))
        except ValueError:
            pass
    return values

def nearby(a, b):
    """Same line in either direction, or a close vertically aligned neighbor."""
    height = max(a["height"], b["height"], 1)
    dy = abs(a["cy"]-b["cy"]) / height
    if dy < .65:
        return 2.0 - min(abs(a["cx"]-b["cx"]) / (12*height), 1)
    overlap = min(a["x2"], b["x2"]) - max(a["x1"], b["x1"])
    if dy < 2.2 and overlap > 0:
        return .85 - .2*dy
    return None

def choose(candidates, margin=.45):
    if not candidates:
        return field()
    best_by_value = {}
    for candidate in candidates:
        value = candidate["value"]
        if value not in best_by_value or candidate["score"] > best_by_value[value]["score"]:
            best_by_value[value] = candidate
    ranked = sorted(best_by_value.values(), key=lambda c: c["score"], reverse=True)
    if len(ranked) > 1 and ranked[0]["score"] - ranked[1]["score"] < margin:
        return field(evidence="Ambiguous: " + repr([(c["value"], round(c["score"], 2))
                                                   for c in ranked[:3]]))
    return ranked[0]

def extract_date(records):
    labels = [r for r in records if DATE_LABEL.search(label_text(r["text"]))]
    candidates = []
    for r in records:
        for value in date_values(r["text"]):
            support = max((nearby(r, lab) or 0 for lab in labels), default=0)
            candidates.append(field(value, 2 + support + r["confidence"],
                                    r["confidence"], r["text"]))
    return choose(candidates)

# Decimal amounts are preferred; whole amounts require an explicit currency token.
AMOUNT_RE = re.compile(
    r"(?<![\d./:\-])(?:\d{1,3}(?:[ ,]\d{3})+|\d+)[.,]\d{2}(?![\d/:\-])")
def amount_values(text):
    text = DATE_RE.sub(" ", normalize(text))
    text = re.sub(r"\d{1,2}:\d{2}(?::\d{2})?", " ", text)
    values = []
    for match in AMOUNT_RE.finditer(text):
        number = match.group().replace(" ", "")
        if number[-3] == ",":
            number = number[:-3].replace(",", "").replace(".", "") + "." + number[-2:]
        else:
            number = number.replace(",", "")
        try:
            value = Decimal(number)
            if 0 < value < Decimal("10000000"):
                values.append(value)
        except InvalidOperation:
            pass
    if not values and re.search(r"\bSAR\b|\bSR\b|ريال|ر\.س", text, re.I):
        values = [Decimal(m) for m in re.findall(r"(?<![\d.,])\b\d{1,7}\b(?![.,]\d)", text)
                  if Decimal(m) > 0]
    return values

EXCLUDED_TOTAL = re.compile(
    r"sub\s*total|total taxable|taxable amount|total vat|vat amount|before vat|"
    r"before tax|discount|quantity|quantities|قبل الضريب|خصم|كميات|"
    r"اجمالي.*(?:القيمه المضافه|القيمة المضافة|الخاضع)|ضريبه القيمه المضافه")
STRONG_TOTAL = re.compile(
    r"grand total|total\s*(?:incl|with)|amount due|total paid|net total|"
    r"اجمالي.*(?:شامل|مع الضريب)|المطلوب|المطلو\b|الصافي|المبلغ المستحق|المدفوع")
GENERAL_TOTAL = re.compile(r"\btotal\b|الاجمالي|اجمالي|المجموع")
def total_priority(text):
    text = label_text(text)
    if EXCLUDED_TOTAL.search(text):
        return 0
    if STRONG_TOTAL.search(text):
        return 4
    if GENERAL_TOTAL.search(text):
        return 2.5
    return 0


NUMBER_WORDS = dict(zip(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(),
    range(20)))
NUMBER_WORDS.update(dict(zip(
    "twenty thirty forty fifty sixty seventy eighty ninety".split(), range(20, 100, 10))))

def words_integer(text):
    words = re.findall(r"[a-z]+", text.lower().replace("-", " "))
    value, group, used = 0, 0, False
    for word in words:
        if word in NUMBER_WORDS:
            group += NUMBER_WORDS[word]
            used = True
        elif word == "hundred" and 0 < group < 10:
            group *= 100
        elif word in ("thousand", "million") and group:
            value += group * (1000 if word == "thousand" else 1000000)
            group = 0
        elif word not in ("and", "only", "saudi"):
            return None
    return value + group if used else None

def amount_in_words(text):
    # Explicit currency and halala wording are required, not arbitrary prose.
    match = re.fullmatch(
        r"\s*(.+?)\s+(?:saudi\s+)?riyals?\s+and\s+(.+?)\s+halalas?\s+only[. ]*",
        normalize(text).lower())
    if not match:
        return None
    whole, fraction = (words_integer(part) for part in match.groups())
    if whole is None or fraction is None or not 0 <= fraction < 100:
        return None
    return Decimal(whole) + Decimal(fraction)/100

def extract_total(records):
    candidates = []
    for label in records:
        priority = total_priority(label["text"])
        if not priority:
            continue
        for r in records:
            proximity = 2.4 if r is label else nearby(label, r)
            if proximity is None:
                continue
            # Never borrow a subtotal, tax, discount or identifier box.
            if EXCLUDED_TOTAL.search(label_text(r["text"])):
                continue
            if re.search(r"phone|tel|invoice no|رقم|%", label_text(r["text"])):
                continue
            amounts = amount_values(r["text"])
            for value in amounts:
                conf = min(label["confidence"], r["confidence"])
                score = priority + proximity + conf - (1 if len(amounts) > 1 else 0)
                candidates.append(field(value, score, conf,
                                        label["text"] + " -> " + r["text"]))

    if not candidates:
        word_labels = [r for r in records if "amount in words" in label_text(r["text"])]
        for r in records:
            value = amount_in_words(r["text"])
            if value is None:
                continue
            labels = [lab for lab in word_labels
                      if abs(lab["cy"]-r["cy"]) < 3*max(lab["height"],r["height"])]
            if labels:
                conf = min(r["confidence"], max(lab["confidence"] for lab in labels))
                candidates.append(field(value, 4.5 + conf, conf,
                                        "Currency amount in words: " + r["text"]))
    return choose(candidates, margin=.65)

MERCHANT_EXCLUDED = re.compile(
    r"invoice|receipt|tax|vat|فاتور|ضريب|printed|date|التاريخ|رقم|total|اجمالي|"
    r"cashier|كاشير|crn|commercial|www\.|@|هاتف|شارع|address|العنوان|"
    r"payment|customer|للعميل|العميل|سجل|page|صفحه|صفحة|branch|فرع|riyadh|الرياض|"
    r"handed|original|اصل|check|road|roao|طريق|ملخص|تسليم|سلبم|سليم")
BUSINESS = re.compile(r"^(?:مطعم|مخبز|اسواق|شركة|مؤسسة|مكتبة)\s")

def merchant_domains(records):
    evidence = []
    for record in records:
        clean = normalize(record["text"]).lower()
        matches = re.finditer(
            r"(?:www\s*[.,]\s*|https?://)([a-z][a-z0-9-]{3,})|"
            r"\b([a-z][a-z0-9-]{3,})\s*\.\s*(?:com|sa|net|org)\b", clean)
        for match in matches:
            evidence.append((match.group(1) or match.group(2), record))
    return evidence

def merchant_allowed(text):
    clean = label_text(text)
    letters = sum(c.isalpha() for c in clean)
    is_website = bool(re.search(r"www\s*[.,]|https?://|[a-z0-9-]+\.(?:com|sa|net|org)\b", clean))
    return (letters >= 4 and letters/max(len(clean),1) > .65
            and not MERCHANT_EXCLUDED.search(clean)
            and not is_website and not re.search(r"\d{3}", clean))

def extract_merchant(records, shape):
    h, w = shape[:2]
    header = [r for r in records if r["cy"] < h*.30]
    options = []
    domains = merchant_domains(records)
    typical_height = np.median([r["height"] for r in records]) if records else 1
    for row in grouped_rows(header):
        good = [r for r in row if merchant_allowed(r["text"])]
        if not good:
            continue

        anchors = [r for r in good if BUSINESS.search(label_text(r["text"]))]
        if anchors:
            anchor = max(anchors, key=lambda r: r["confidence"])
            good = [r for r in good if max(0, anchor["x1"]-r["x2"], r["x1"]-anchor["x2"])
                    < 1.5*max(anchor["height"], r["height"])]
        # Do not treat words beside "www" as independent merchant headers.
        good = [r for r in good if not any(
            abs(r["cy"]-web["cy"]) < .6*max(r["height"], web["height"])
            for _, web in domains)]
        if not good:
            continue
        text = row_text(good)
        conf = float(np.mean([r["confidence"] for r in good]))
        size = max(r["height"] for r in good) / max(typical_height, 1)
        prefix = bool(BUSINESS.search(label_text(text)))
        score = (2.0 + 1.8*prefix + min(size, 2)*.5
                 + .7*(1-min(r["cy"] for r in good)/(h*.30)) + conf)
        latin = re.sub(r"[^a-z]", "", text.lower())
        domain_support = max(
            (SequenceMatcher(None, latin, stem).ratio()
             for stem, web in domains if web["confidence"] >= .35), default=0) if latin else 0
        score += 2*domain_support if domain_support >= .60 else 0
        if conf < .15:
            score -= 1
        candidate = field(text, score, conf, "Header row: " + text)
        if domain_support >= .60:
            candidate["evidence"] += f"; OCR domain similarity {domain_support:.2f}"
            if domain_support < .90 or conf < .50:
                candidate["confidence"] = "Low"
        options.append((candidate, good))
    if not options:
        return field()
    chosen, boxes = max(options, key=lambda pair: pair[0]["score"])
    # Join adjacent prominent Arabic name rows, only with an explicit business prefix.
    for candidate, other in options:
        if candidate is chosen:
            continue
        gap = abs(np.mean([r["cy"] for r in boxes])-np.mean([r["cy"] for r in other]))
        height = max(r["height"] for r in boxes+other)
        both_arabic = all(re.search(r"[\u0600-\u06ff]", r["text"]) for r in boxes+other)
        if (both_arabic and gap < .95*height
            and (BUSINESS.search(label_text(chosen["value"]))
                 or BUSINESS.search(label_text(candidate["value"])))):
            combined = sorted([boxes, other], key=lambda rs: min(r["cy"] for r in rs))
            chosen = field(" ".join(row_text(rs) for rs in combined),
                           chosen["score"], min(chosen["ocr"], candidate["ocr"]),
                           "Adjacent business header rows")
            break
    return chosen

def extract_fields(records, shape):
    return dict(merchant=extract_merchant(records, shape),
                date=extract_date(records), total=extract_total(records))


def combine_fields(passes):
    result = {}
    for name in ("merchant", "date", "total"):
        initial = passes[0]["fields"][name]
        # The crop is for uncertain fields. Preserve reliable original evidence.
        if initial["value"] is not None and initial["confidence"] in ("High", "Medium"):
            result[name] = initial.copy()
            continue
        found = [p["fields"][name] for p in passes if p["fields"][name]["value"] is not None]
        # Repeated exact evidence gives a small bonus, not permission to invent text.
        candidates = []
        for candidate in found:
            candidate = candidate.copy()
            support = sum(c["value"] == candidate["value"] for c in found)
            candidate["score"] += .2 * (support - 1)
            candidates.append(candidate)
        if name == "merchant" and candidates:
            best = max(candidates, key=lambda c: c["score"])
            equivalent = [c for c in candidates if label_text(c["value"]) == label_text(best["value"])]
            best = max(equivalent, key=lambda c: c["ocr"]).copy()
            if len(equivalent) < len(candidates):
                best["confidence"] = "Low"
                best["evidence"] += " (OCR passes disagree on spelling)"
            result[name] = best
        else:
            result[name] = choose(candidates, margin=.65)
    return result


def fallback_region(image, records, uncertain):
    h, w = image.shape[:2]
    # Prefer a crop that covers several missing fields when it stays compact.
    header = (0, min(h, max(1, int(.35*h))))
    if "total" in uncertain:
        labels = [r for r in records if total_priority(r["text"])]
        if labels:
            label = max(labels, key=lambda r: (total_priority(r["text"]), r["confidence"]))
            pad = max(5*label["height"], .05*h)
            region = (max(0, int(label["y1"]-pad)), min(h, int(label["y2"]+pad)))
            if len(uncertain) > 1 and region[1] < .50*h:
                return 0, region[1], "upper transaction area"
            return *region, "total label neighborhood"
        if len(uncertain) > 1:
            return 0, max(1, int(.42*h)), "upper transaction area"
        return int(.45*h), h, "lower receipt total area"
    if "date" in uncertain and "merchant" not in uncertain:
        labels = [r for r in records if DATE_LABEL.search(label_text(r["text"]))]
        if labels:
            label = max(labels, key=lambda r: r["confidence"])
            pad = max(4*label["height"], .06*h)
            return max(0, int(label["y1"]-pad)), min(h, int(label["y2"]+pad)), "date label neighborhood"
        timestamps = [r for r in records if re.search(r"\d{1,2}:\d{2}", normalize(r["text"]))]
        if timestamps:
            line = max(timestamps, key=lambda r: r["confidence"])
            pad = max(3*line["height"], .04*h)
            return max(0, int(line["y1"]-pad)), min(h, int(line["y2"]+pad)), "timestamp neighborhood"
    return *header, "merchant/date header area"

def _process_invoice(image, max_passes=2):
    if max_passes not in (1, 2):
        raise ValueError("Use one initial pass and at most one fallback")
    start = time.perf_counter()
    shape = image.shape
    passes = []
    def run(name, pixels, offset=(0, 0), source_shape=None):
        tick = time.perf_counter()
        records = detect(pixels, shape, offset, source_shape)
        ocr_seconds = time.perf_counter()-tick
        passes.append(dict(variant=name, seconds=ocr_seconds, records=records,
                           fields=extract_fields(records, shape)))
    run("initial original-color (bounded)", resize_bound(image))
    result = combine_fields(passes)
    uncertain = [k for k, v in result.items() if v["confidence"] in ("Low", "Not Found")]
    if uncertain and max_passes == 2:
        y1, y2, reason = fallback_region(image, passes[0]["records"], uncertain)
        crop = image[y1:y2, :]
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        enhanced = cv2.createCLAHE(clipLimit=2, tileGridSize=(8, 8)).apply(gray)
        run("fallback CLAHE: " + reason, resize_bound(enhanced, 2000, enlarge=True),
            offset=(0, y1), source_shape=crop.shape[:2])
        result = combine_fields(passes)
    return result, passes, time.perf_counter()-start



def scan_invoice(source, *, max_passes=2):
    """Extract invoice merchant/date/total (all tentative; employee must verify).

    source: image bytes (e.g. FastAPI UploadFile.read()) or a JPG/PNG/JFIF/WEBP path.
    Synchronous CPU-heavy call: from an async API endpoint use run_in_threadpool.
    If another request is scanning in the same process, raises OCRBusyError.
    """
    if not _scan_slot.acquire(blocking=False):
        raise OCRBusyError("Invoice scanner is busy. Please retry shortly.")
    try:
        image = load_image(source)
        fields, passes, elapsed = _process_invoice(image, max_passes=max_passes)
        amount = fields["total"]["value"]
        # Reuse existing OCR text: category classification must not trigger
        # additional EasyOCR passes.
        ocr_text = " ".join(
            record["text"] for ocr_pass in passes for record in ocr_pass["records"]
        )
        category = predict_category(fields["merchant"]["value"], ocr_text)
        return {
            "merchant_name": fields["merchant"]["value"],
            "invoice_date": fields["date"]["value"],
            "total_amount": float(amount) if amount is not None else None,
            "currency": "SAR",
            "suggested_category": category["category"],
            "category_confidence": category["confidence"],
            "confidence": {
                "merchant": fields["merchant"]["confidence"],
                "date": fields["date"]["confidence"],
                "total": fields["total"]["confidence"],
            },
            "ocr_passes": len(passes),
            "processing_seconds": round(elapsed, 2),
        }
    finally:
        _scan_slot.release()


if __name__ == "__main__":
    import argparse
    import json

    parser = argparse.ArgumentParser(description="Scan a receipt image")
    parser.add_argument("image", help="Path to JPG/PNG/JFIF/WEBP invoice")
    args = parser.parse_args()
    print(json.dumps(scan_invoice(args.image), ensure_ascii=False, indent=2))
