from io import BytesIO
from importlib.util import module_from_spec, spec_from_file_location
from logging import getLogger
from os import getenv
from pathlib import Path
from threading import Lock
from uuid import uuid4
from warnings import catch_warnings, simplefilter

from fastapi import HTTPException, UploadFile


# receipt files are stored outside the frontend and served by the API
receipt_directory = Path(getenv("MASROOF_RECEIPT_DIR") or (Path.home() / ".masroof" / "receipts"))
max_receipt_size = 5 * 1024 * 1024
receipt_types = {
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
}
logger = getLogger(__name__)
ocr_file = Path(__file__).resolve().parents[3] / "ml" / "src" / "invoice_ocr.py"
ocr_load_lock = Lock()
ocr_module = None


# check the file size and make sure the contents match the extension
def read_receipt_upload(upload: UploadFile, *, images_only: bool = False):
    extension = Path(upload.filename or "").suffix.lower()
    if extension in {".jpeg", ".jfif"}:
        extension = ".jpg"
    if images_only and (extension not in receipt_types or extension == ".pdf"):
        raise HTTPException(status_code=415, detail="Scan a JPG, JPEG, PNG, JFIF, or WebP receipt.")
    if extension not in receipt_types:
        raise HTTPException(status_code=415, detail="Use a JPG, JPEG, PNG, JFIF, WebP, or PDF receipt.")

    content = upload.file.read(max_receipt_size + 1)
    if not content:
        raise HTTPException(status_code=422, detail="The receipt is empty.")
    if len(content) > max_receipt_size:
        raise HTTPException(status_code=413, detail="The receipt must be 5 MB or smaller.")

    try:
        from PIL import Image, UnidentifiedImageError
        from pypdf import PdfReader
        from pypdf.errors import PyPdfError
    except ImportError as error:
        raise HTTPException(status_code=503, detail="Receipt validation is unavailable.") from error

    try:
        if extension == ".pdf":
            if not content.startswith(b"%PDF-"):
                raise ValueError("Invalid PDF header.")
            pdf = PdfReader(BytesIO(content))
            if pdf.is_encrypted or not pdf.pages:
                raise ValueError("The PDF must contain a readable page.")
        else:
            with catch_warnings():
                simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(BytesIO(content)) as image:
                    if Image.MIME.get(image.format) != receipt_types[extension]:
                        raise ValueError("Image format does not match the extension.")
                    image.verify()
    except (
        PyPdfError, UnidentifiedImageError, OSError, ValueError, SyntaxError,
        Image.DecompressionBombError, Image.DecompressionBombWarning, RecursionError,
    ) as error:
        raise HTTPException(status_code=415, detail="The receipt file is not valid.") from error

    return content, extension


# load the OCR module once and keep its EasyOCR reader for later scans
def load_invoice_ocr():
    global ocr_module
    with ocr_load_lock:
        if ocr_module is None:
            spec = spec_from_file_location("masroof_invoice_ocr", ocr_file)
            if spec is None or spec.loader is None:
                raise ImportError("Invoice OCR module is unavailable.")
            module = module_from_spec(spec)
            spec.loader.exec_module(module)
            ocr_module = module
        return ocr_module


# scan the same image used for the receipt without storing it
def scan_receipt(content: bytes, *, max_passes: int = 1) -> dict:
    try:
        ocr = load_invoice_ocr()
    except (ImportError, OSError):
        logger.exception("Could not load invoice OCR")
        raise HTTPException(status_code=503, detail="Receipt scanning is unavailable.")

    try:
        return ocr.scan_invoice(content, max_passes=max_passes)
    except ocr.OCRBusyError:
        raise HTTPException(
            status_code=429,
            detail="Receipt scanner is busy. Try again shortly.",
            headers={"Retry-After": "3"},
        )
    except ocr.OCRInputError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except (RuntimeError, OSError, ocr.cv2.error):
        logger.exception("Invoice OCR failed")
        raise HTTPException(status_code=503, detail="Receipt scanning is unavailable.")


# generate the stored filename on the server
def save_receipt(content: bytes, extension: str) -> str:
    receipt_directory.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid4().hex}{extension}"
    path = receipt_directory / filename
    with path.open("xb") as file:
        file.write(content)
    return filename


# make sure the stored path stays inside the receipt directory
def receipt_file(filename: str) -> Path:
    path = (receipt_directory / filename).resolve()
    if path.parent != receipt_directory.resolve() or path.suffix not in receipt_types:
        raise HTTPException(status_code=404, detail="Receipt not found.")
    return path
