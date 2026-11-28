
from pathlib import Path
from statistics import mean

from src.invoice_ocr import scan_invoice

# Invoice folder
invoice_folder = Path(__file__).resolve().parent / "notebooks" / "invoices"

# All 7 test invoices
invoice_names = [
    "0047.jpg",
    "0048.jpg",
    "1.webp",
    "image (1).jpg",
    "image.jpg",
    "invoice.jfif",
    "tamimi.webp",
]

results = []

for name in invoice_names:
    path = invoice_folder / name

    if not path.exists():
        print(f"\nFile not found: {name}")
        continue

    print(f"\nProcessing: {name}")

    try:
        result = scan_invoice(path)
        results.append(result)

        print("-" * 45)
        print("Merchant:", result.get("merchant_name"))
        print("Date:", result.get("invoice_date"))
        print("Total (SAR):", result.get("total_amount"))
        print("Category:", result.get("suggested_category"))
        print("Category Confidence:", result.get("category_confidence"))
        print("OCR Passes:", result.get("ocr_passes"))
        print("Time (s):", result.get("processing_seconds"))
        print("-" * 45)

    except Exception as e:
        print(f"ERROR: {e}")

print("\n========== SUMMARY ==========")
print("Successfully processed:", len(results))
print("Categories detected:", sum(
    r.get("suggested_category") is not None for r in results
))
print("Amounts detected:", sum(
    r.get("total_amount") is not None for r in results
))
print("Dates detected:", sum(
    r.get("invoice_date") is not None for r in results
))

times = [
    r["processing_seconds"]
    for r in results
    if isinstance(r.get("processing_seconds"), (int, float))
]

if times:
    print("Average processing time:", round(mean(times), 2), "seconds")
