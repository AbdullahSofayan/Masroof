# Masroof — Invoice OCR (ML module)

## Purpose

`ml/src/invoice_ocr.py` extracts **merchant name**, **invoice date**, and **final amount** from a receipt image using EasyOCR (Arabic and English). It returns candidate values for employee review. **This module does not provide an API endpoint or submit expenses.**

## Files

```text
ml/
├── src/invoice_ocr.py
├── notebooks/invoice_ocr.ipynb   # experiments and evaluation
├── notebooks/invoices/           # local test images; do not commit private receipts
├── requirements-ocr.txt
└── docs/OCR_USAGE.md             # this document
```

## Dependencies and installation

From the Masroof repository root on Windows with Git Bash:

```bash
source ml/.venv/Scripts/activate
python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r ml/requirements-ocr.txt
python -c "import easyocr, cv2, torch, torchvision, numpy; print('OCR dependencies OK')"
```

`requirements-ocr.txt` lists `easyocr`, `opencv-python-headless`, `numpy`, `torch`, and `torchvision`. It describes what to install; **it does not automatically install dependencies in the backend's deployment environment**. The deployment owner must add this requirements file to their build/install process. Use a supported Python environment and compatible package versions. Avoid installing both `opencv-python` and `opencv-python-headless` in the same environment unless their overlap has been resolved.

EasyOCR model files must be cached on the target machine before regular operation. For a **one-time development setup** (Git Bash):

```bash
MASROOF_OCR_ALLOW_DOWNLOAD=1 python -c "from ml.src.invoice_ocr import warmup_ocr; warmup_ocr(); print('OCR weights ready')"
```

After setup, normal calls do not need `MASROOF_OCR_ALLOW_DOWNLOAD=1`. The module defaults to disabling downloads at runtime.

## Run a receipt from the command line

From the repository root:

```bash
python ml/src/invoice_ocr.py ml/notebooks/invoices/tamimi.webp
```

This prints a JSON result. The OCR model can take time to initialize and CPU processing can be slow.

## Use from Python

```python
from ml.src.invoice_ocr import scan_invoice

result = scan_invoice("ml/notebooks/invoices/tamimi.webp")
print(result)
```

The function also accepts raw image bytes (useful for callers that already have image content):

```python
from pathlib import Path
from ml.src.invoice_ocr import scan_invoice

image_bytes = Path("ml/notebooks/invoices/tamimi.webp").read_bytes()
result = scan_invoice(image_bytes)
```

### Output structure

```python
{
    "merchant_name": "<OCR candidate or None>",
    "invoice_date": "YYYY-MM-DD or None",
    "total_amount": 399.80,  # float or None; example only
    "currency": "SAR",
    "confidence": {
        "merchant": "Low",      # High / Medium / Low / Not Found
        "date": "High",
        "total": "High"
    },
    "ocr_passes": 1,            # 1 or 2 by default
    "processing_seconds": 18.2 # varies by device and image
}
```

**Important:** `currency` is currently set to `"SAR"` by the code; it is **not automatically read or verified from the invoice**. Do not treat that field as evidence that a receipt is in SAR, especially for non-Saudi receipts. The caller must validate currency or the module must be extended before using currency for accounting.

Each extracted field is a **suggestion**, not a verified accounting fact. Employees should be able to correct values, especially merchant names and ambiguous totals.

## Behavior and limits

- Supported image types: JPG, JPEG, PNG, JFIF, WEBP. **PDF is not directly supported.**
- Maximum input file size: **5 MB**; maximum decoded image size: **20 million pixels**.
- OCR supports Arabic and English with CPU (`gpu=False`).
- EasyOCR `Reader` is created lazily and reused **once per Python process**. The caller can call `warmup_ocr()` during its own initialization.
- One OCR scan is allowed at a time **per Python process**. If another scan is running, `scan_invoice()` raises `OCRBusyError` immediately. This is not a global limit across separate processes or servers.
- `max_passes=1` disables the targeted fallback scan; `max_passes=2` (default) allows at most one additional pass.
- Bad images, unsupported extensions and over-limit images raise `OCRInputError`.
- This is a synchronous, CPU-intensive function. The backend team decides how to run it safely and how to translate exceptions to HTTP responses. API integration is **out of scope** for this ML deliverable.

## Basic verification

```bash
python -c "from ml.src.invoice_ocr import get_reader; print(get_reader() is get_reader())"
```

Expected output: `True` (same cached reader within this Python process).

For a simple batch check from the repository root:

```python
from pathlib import Path
from ml.src.invoice_ocr import scan_invoice

for image in sorted(Path("ml/notebooks/invoices").iterdir()):
    if image.suffix.lower() not in {".jpg", ".jpeg", ".png", ".jfif", ".webp"}:
        continue
    try:
        result = scan_invoice(image)
        print(image.name, result["merchant_name"], result["invoice_date"],
              result["total_amount"], result["processing_seconds"])
    except Exception as exc:
        print(image.name, type(exc).__name__, str(exc))
```

For accuracy reporting, compare results with independently verified values in the notebook; never hardcode known merchants, dates, or amounts in the extraction module. Keep receipts and confidential OCR text out of logs and public repositories.

## Handoff to the backend team

Provide `ml/src/invoice_ocr.py`, `ml/requirements-ocr.txt`, this usage document, and the test results from `ml/notebooks/invoice_ocr.ipynb`. The backend team owns dependency installation on the server, request upload handling, API endpoints, threadpool/background execution, HTTP error handling, and any multi-worker queue or global concurrency limit.
