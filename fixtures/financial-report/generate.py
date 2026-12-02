"""Original MIT-licensed financial test PDFs. No real company or account data.

The files are deterministic (ReportLab invariant=1). The last sample contains
only an image: reading it must not pretend that a text-layer parser performed OCR.
"""
from io import BytesIO
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader

ROOT = Path(__file__).resolve().parent


def document(name, pages):
    pdf = canvas.Canvas(str(ROOT / name), pagesize=(612, 792), invariant=1, pageCompression=1)
    pdf.setTitle("Original synthetic financial disclosure - MIT")
    pdf.setAuthor("Open ETF Agent synthetic fixtures")
    for number, rows in enumerate(pages, 1):
        pdf.setFont("Helvetica-Bold", 16)
        pdf.drawString(48, 744, "SYNTHETIC FINANCIAL DISCLOSURE")
        pdf.setFont("Helvetica", 11)
        y = 705
        for row in rows:
            if isinstance(row, tuple):
                pdf.drawString(48, y, row[0])
                pdf.drawRightString(530, y, row[1])
            else:
                pdf.drawString(48, y, row)
            y -= 28
        pdf.setFont("Helvetica", 9)
        pdf.drawString(48, 42, f"Original test data. MIT license. Physical page {number}.")
        pdf.showPage()
    pdf.save()


document("orion-fy2024.pdf", [[
    "Orion Synthetic Company - FY2024", "Period: 2024-01-01 through 2024-12-31", "USD million; consolidated; US-GAAP",
    ("Revenue", "1,000"), ("Net income", "100"), ("Tax adjustment", "20"),
    "Non-GAAP net income is US-GAAP net income plus tax adjustment.",
]])
document("orion-fy2025.pdf", [[
    "Orion Synthetic Company - FY2025", "Period: 2025-01-01 through 2025-12-31", "USD billion; consolidated; US-GAAP",
    ("Revenue", "1.2"), ("Net income", "0.12"), ("Tax adjustment", "0.03"),
    ("Non-GAAP net income", "0.15"), "Non-GAAP net income excludes the tax adjustment.",
]])
document("lyra-fy2024.pdf", [[
    "Lyra Synthetic Company - FY2024", "Period: 2024-01-01 through 2024-12-31", "USD million; consolidated; US-GAAP",
    ("Revenue", "600"), "Income table continues on physical page 2.",
], [
    "Lyra Synthetic Company - income table continued", "Unit, period and accounting headers are on physical page 1.",
    ("Net income", "60"),
]])
document("lyra-fy2025.pdf", [[
    "Lyra Synthetic Company - FY2025", "Period: 2025-01-01 through 2025-12-31", "USD million; consolidated; US-GAAP",
    ("Revenue", "750"), ("Net income", "--"), "Net income was not disclosed in this synthetic statement.",
]])

image = Image.new("RGB", (1224, 1584), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 28)
for line, text in enumerate(["SYNTHETIC SCANNED DISCLOSURE", "Orion Synthetic Company - FY2025", "Revenue 999 USD million", "Image only. Text extraction must stay unavailable.", "Original test data. MIT license."]):
    draw.text((96, 120 + line * 72), text, fill="#18303d", font=font)
pdf = canvas.Canvas(str(ROOT / "scan-image-only.pdf"), pagesize=(612, 792), invariant=1)
pdf.drawImage(ImageReader(image), 0, 0, 612, 792)
pdf.showPage()
pdf.save()
