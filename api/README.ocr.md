# Receipt OCR integration

Masroof uses the EasyOCR module in `ml/src/invoice_ocr.py` to suggest expense fields from a receipt image. The backend connects that module to the expense form through `POST /receipts/scan`. Scanning returns suggestions. The receipt is stored when the attachment is uploaded after the expense is saved.

## Scan a receipt

Send `POST /receipts/scan` as `multipart/form-data` with the employee's Bearer token.

| Field | Value |
| --- | --- |
| `file` | The selected receipt image. Accept JPG, JPEG, PNG, JFIF, or WebP, up to 5 MB. |
| `enhanced` | Omit for the first scan. Send `true` when the employee requests an enhanced rescan. |

The first scan uses one OCR pass. An enhanced scan processes the same image again and allows a second pass over an improved crop if a result is missing or has low confidence. The regular attachment endpoint also accepts PDF.

```js
const body = new FormData();
body.append("file", receiptFile);
if (enhanced) body.append("enhanced", "true");

const response = await fetch(`${apiUrl}/receipts/scan`, {
  method: "POST",
  headers: { Authorization: `Bearer ${accessToken}` },
  body,
});
```

Let the browser set the multipart `Content-Type` and boundary. Scan duration varies with the image and hardware, especially for enhanced scans. Give the scan request its own timeout and keep the form available for manual entry after a failure.

## Read the response

```json
{
  "merchant_name": "AL TAMIMI MARKETS",
  "invoice_date": "2026-11-28",
  "total_amount": 115.0,
  "suggested_category": "Food",
  "category_id": 1,
  "category_confidence": "Medium",
  "confidence": {
    "merchant": "Medium",
    "date": "High",
    "total": "Medium"
  },
  "processing_seconds": 11.62
}
```

Missing suggestions return `null`. Read `category_id` to select an option in the form. If the model proposes a category name that does not match a category in MySQL, `category_id` is `null`.

## Frontend flow

1. In the new expense form, show the receipt picker first. Keep the selected `File` for both scanning and uploading. Accept `.jpg`, `.jpeg`, `.png`, `.jfif`, and `.webp` for scanning and uploading. Treat JFIF as JPEG. Also allow `.pdf` for attachment upload.
2. Scan an image after selection and show a loading state. For a PDF or a failed scan, reveal the form for manual entry.
3. Populate Merchant name from `merchant_name`, Amount from `total_amount`, Expense date from `invoice_date`, and Category from `category_id`. Keep the fields editable. A missing suggestion leaves the corresponding field blank.
4. Show a review hint for `Medium` and `Low` confidence. `High` is still editable. `Not Found` calls for manual entry. These are levels supplied by the model, and a successful scan can return no suggestions for a field.
5. Provide a **Rescan with enhancement** action. Send the same file with `enhanced=true`. Preserve every field the employee has edited. Ignore a response if it belongs to a receipt the employee has since removed or replaced.
6. On submission, send the employee's final values to `POST /expenses`. Use `expense_date`, `amount`, `category_id`, `description`, and optional `merchant_name`. Then upload the original file to `POST /expenses/{id}/attachment` with multipart field `file`.
7. Display `merchant_name` in expense details when present. A pending expense can update it using `PATCH /expenses/{id}`. Omit the field to keep its current value or send `null` to clear it.

The model does not verify the receipt currency. The employee should confirm the amount is appropriate for the SAR field before submitting.

## Scan errors

| Status | Frontend behavior |
| --- | --- |
| `401` / `403` | Use the existing session and permission handling. Scanning requires an employee account. |
| `413` / `415` / `422` | Show the API message. Allow the employee to replace the file or enter the expense details manually when the file is valid for regular attachment. |
| `429` | The scanner is busy. Allow a retry or manual entry. |
| `503` or timeout | Show that scanning is unavailable and allow manual entry. |

## Backend setup

- Install the packages in [ml/requirements-ocr.txt](../ml/requirements-ocr.txt) in the API's Python environment and cache the EasyOCR model weights. See the [OCR module guide](../ml/docs/OCR_USAGE.md) for setup and warmup.
- Run [the merchant name migration](migrations/001_add_expense_merchant_name.sql) once on existing MySQL databases before starting the updated API. New databases get the column from the expense model.
