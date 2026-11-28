# Masroof — Invoice OCR (ML module)

## Purpose and scope

`ml/src/invoice_ocr.py` uses **EasyOCR** (Arabic and English) to extract proposed expense information from a receipt image:

- Merchant name (`merchant_name`)
- Invoice date (`invoice_date`)
- Final payable amount (`total_amount`)
- **Suggested expense category (`suggested_category`)**, using rule-based text classification
- Confidence indicators and processing diagnostics

All extracted values are **suggestions for employee review**, not verified accounting data. This module is a standalone ML component: **it does not create an API endpoint, save an expense, or change the frontend**.

## Project files

```text
ml/
├── src/
│   └── invoice_ocr.py           # OCR + rule-based category classification
├── notebooks/
│   ├── invoice_ocr.ipynb        # experiments and evaluation
│   └── invoices/               # local test receipts (ignored by Git)
├── test_invoice_ocr.py         # run the 7-image test from the terminal
├── requirements-ocr.txt        # OCR runtime dependencies
└── docs/
    └── OCR_USAGE.md            # this document
```

**Privacy:** Do not commit real/private receipts, raw OCR text containing personal information, or the `.venv` environment. The images in `notebooks/invoices/` are local test data and should remain Git-ignored.

## Dependencies and setup (Windows / Git Bash)

Run these commands from the **Masroof repository root**. Use the same Python environment that will execute `invoice_ocr.py`.

```bash
source ml/.venv/Scripts/activate

# Install CPU PyTorch and torchvision first if they are not already installed.
python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu

python -m pip install -r ml/requirements-ocr.txt
python -c "import easyocr, cv2, numpy, torch, torchvision; print('OCR dependencies OK')"
```

The current `ml/requirements-ocr.txt` lists `easyocr`, `opencv-python-headless`, `numpy`, `torch`, and `torchvision`. This file **declares** dependencies; it does not prove that they are installed on the production server. The backend/deployment team must include them in the environment used by the service. Ensure compatible versions, and avoid mixing `opencv-python` and `opencv-python-headless` in one environment without resolving their overlapping packages.

### Download model weights once (first-time setup only)

EasyOCR model weights must already be cached for normal execution. To download them **once** during development, run:

```bash
MASROOF_OCR_ALLOW_DOWNLOAD=1 python -c "from ml.src.invoice_ocr import warmup_ocr; warmup_ocr(); print('OCR model ready')"
```

After the model is cached, the environment variable is not needed. `get_reader()` initializes EasyOCR on its **first call** and reuses that reader for later scans **within the same Python process**. `warmup_ocr()` explicitly checks/preloads it; the module disables automatic model downloads by default.

## Run a single invoice from the terminal

From the repository root:

```bash
python ml/src/invoice_ocr.py ml/notebooks/invoices/tamimi.webp
```

Or from inside `ml/`:

```bash
python src/invoice_ocr.py notebooks/invoices/tamimi.webp
```

The script prints a JSON object. Initial model loading can take time, and CPU OCR on complicated receipts may be slow.

## Call the module from Python

```python
from ml.src.invoice_ocr import scan_invoice

result = scan_invoice("ml/notebooks/invoices/tamimi.webp")
print(result)
```

The function also accepts **raw image bytes** (no temporary file required):

```python
from pathlib import Path
from ml.src.invoice_ocr import scan_invoice

image_bytes = Path("ml/notebooks/invoices/tamimi.webp").read_bytes()
result = scan_invoice(image_bytes)
```

Optional parameter: `scan_invoice(source, max_passes=1)` runs only the initial OCR pass; `max_passes=2` (the default) permits **one targeted fallback pass** if fields are missing or uncertain.

### Returned result

Example showing the **structure**, not a guaranteed prediction:

```json
{
  "merchant_name": "tonIm/ Imorkets",
  "invoice_date": "2017-12-29",
  "total_amount": 399.8,
  "currency": "SAR",
  "suggested_category": "Food",
  "category_confidence": "Low",
  "confidence": {
    "merchant": "Low",
    "date": "High",
    "total": "High"
  },
  "ocr_passes": 2,
  "processing_seconds": 30.08
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `merchant_name` | `str` or `None` | OCR-supported merchant name; spelling may be wrong |
| `invoice_date` | `str` or `None` | `YYYY-MM-DD` when found |
| `total_amount` | `float` or `None` | Final amount candidate, not independently verified |
| `currency` | `str` | **Always `SAR` in the current code; not detected from the receipt** |
| `suggested_category` | `str` or `None` | One of Masroof's six names; `None` when evidence is insufficient or tied |
| `category_confidence` | `str` | Rule-based heuristic: `Medium`, `Low`, or `Not Found` in the current implementation |
| `confidence` | `dict` | For merchant/date/total: `High`, `Medium`, `Low`, or `Not Found` |
| `ocr_passes` | `int` | Usually 1 or 2 |
| `processing_seconds` | `float` | Processing time for the scan, not a performance guarantee |

**Currency warning:** Do not infer that a receipt is actually in Saudi Riyals from `currency: "SAR"`; this value is hardcoded. The caller must verify currency when necessary.

## Rule-based category classification

After OCR extracts text, `predict_category(merchant_name, ocr_text)` scores text against **six predefined Masroof categories**. It does **not** run a separate AI classifier or an extra OCR pass. Matches in the merchant name receive more weight than matches elsewhere on the receipt. If no useful keywords are found, or the top two category scores tie, it returns `None` with `Not Found` confidence.

| Masroof category | Examples of keywords/evidence |
| --- | --- |
| `Food` | `مطعم`, `مخبز`, `اسواق`, `coffee`, `restaurant`, `supermarket` |
| `Travel` | `طيران`, `فندق`, `flight`, `airline`, `hotel` |
| `Transportation` | `شحن`, `بنزين`, `مواقف`, `shipping`, `taxi`, `fuel` |
| `Office Supplies` | `مكتبة`, `قرطاسية`, `ورق`, `bookstore`, `stationery`, `printer` |
| `IT & Telecom` | `انترنت`, `اتصالات`, `برمجيات`, `internet`, `software`, `telecom` |
| `Equipment & Maintenance` | `معدات`, `صيانة`, `قطع غيار`, `maintenance`, `equipment`, `repair` |

The categories match the names in the Masroof **Add Expense** dropdown. The module returns the **category name, not a `category_id`**. The backend should map the suggestion to an actual category ID using the categories held in the database. The frontend should display it as an **editable suggestion**, never an enforced or automatically submitted category.

### Quick rule-based test (does not load OCR)

From the repository root:

```bash
python -c "from ml.src.invoice_ocr import predict_category; print(predict_category('مطعم الحاج شادي', 'وجبة طعام الإجمالي 91.00'))"
```

A result such as `{'category': 'Food', 'confidence': 'Medium'}` is expected for this example. Rule-based confidence is **not a calibrated probability**. Merchant business type does not always match the expense's actual business purpose (e.g., office supplies bought from a supermarket).

## Test all seven sample invoices from the terminal

The repository includes **`ml/test_invoice_ocr.py`**, a standalone smoke-test script. It calls the **actual `scan_invoice()` function** on these local files:

`0047.jpg`, `0048.jpg`, `1.webp`, `image (1).jpg`, `image.jpg`, `invoice.jfif`, `tamimi.webp`.

From the repository root:

```bash
source ml/.venv/Scripts/activate
python ml/test_invoice_ocr.py
```

Or from the `ml/` directory:

```bash
python test_invoice_ocr.py
```

Make sure the seven test images are present locally under `ml/notebooks/invoices/`; they are not included in Git. The test script prints each invoice's merchant, date, total, suggested category, category confidence, OCR pass count, and processing time. At the end it prints:

- Number of successfully processed files
- Number with a category suggestion
- Number with a detected amount
- Number with a detected date
- Average processing time

**Important:** “Detected” means a non-`None` value; it does **not** automatically mean the value is correct. `test_invoice_ocr.py` is an observational batch/smoke test, not an automated accuracy benchmark with assertions. For correctness, compare its output with manually verified invoice fields in the notebook.

### Latest local test observations (7 images)

These are **recorded results from a previous test run**, not fresh measurements on another machine:

| Metric | Recorded result |
| --- | ---: |
| Successfully processed | 7/7 |
| Correct total amounts (manual check) | 6/7 |
| Correct dates (among receipts with a visible date) | 5/6 |
| Category suggestions detected | 5/7 |
| Category suggestions judged suitable for the test receipts | 5/7 |
| Average processing time | 39.67 seconds |

The Jarir receipt (`1.webp`) remained difficult, with missing date/amount/category and a long processing time. The Cofleur receipt (`invoice.jfif`) produced no category suggestion because OCR could not reliably identify the business. Merchant names can contain OCR spelling errors, and those fields must be reviewed by the employee.

These seven receipts are a **small development set**, not a representative independent dataset; do not interpret the counts above as production accuracy guarantees.

## Input, concurrency, and error handling

- **Supported inputs:** filesystem paths with `.jpg`, `.jpeg`, `.png`, `.jfif`, or `.webp`; or raw image bytes. **PDF is not directly supported.** If the frontend accepts PDF receipts, the backend needs a separate PDF-to-image step or another supported workflow.
- **Size limits:** 5 MB per input image; 20 million decoded pixels.
- **OCR processing:** Arabic + English, CPU (`gpu=False`); additional processing is performed only when needed, with up to two passes by default.
- **Model reuse:** one cached EasyOCR `Reader` **per Python process** (not shared across workers/machines).
- **Concurrency:** one scan at a time **per Python process** via a semaphore. If another scan is in progress, `scan_invoice()` raises `OCRBusyError`. This is **not** a global concurrency limit across multiple workers or servers.
- **Validation errors:** invalid/unsupported/oversize images raise `OCRInputError`; unexpected dependency/model-loading problems can raise other exceptions.
- **Performance:** synchronous and potentially slow. Callers should decide how to handle request timeouts, retries, queues, and worker limits. API integration is the backend team's responsibility.
- **Data handling:** do not automatically save or approve expenses based on extracted values. Allow users to edit `amount`, `date`, and `category`; the merchant should also be reviewable.

## Team handoff

**ML/OCR deliverables:**

- `ml/src/invoice_ocr.py` — reusable `scan_invoice()` and `predict_category()` functions
- `ml/requirements-ocr.txt` — installation requirements
- `ml/test_invoice_ocr.py` — seven-invoice terminal smoke test
- `ml/notebooks/invoice_ocr.ipynb` — experimentation and evaluation
- `ml/docs/OCR_USAGE.md` — this usage guide

**Backend team:** installs runtime dependencies/weights, receives uploaded files, calls `scan_invoice()` with a path or bytes, exposes an endpoint, maps `suggested_category` **name to database ID**, handles input/busy/errors and long-running scans, and provides a global concurrency limit if deploying multiple workers.

**Frontend team:** calls the endpoint after the user uploads a receipt, shows the loading/error states, and fills amount/date/category as **editable suggestions**. When `suggested_category` is `None`, leave category selection manual. The user must review all extracted data before submitting the expense.
