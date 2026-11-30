import { join } from "node:path";
import { arrayBuffer } from "node:stream/consumers";
import PDFDocument from "pdfkit";
import type { Receipt, ReceiptStatus } from "./receipt";

// Renders a Receipt (see receipt.ts) as an A4 PDF. Every section helper takes the top y and returns
// the bottom y, so sections stack with measured heights and long values wrap instead of overlapping.

type Doc = PDFKit.PDFDocument;

// Font and logo files are traced into the server bundle (next.config.ts, outputFileTracingIncludes).
const root = process.cwd();
const ASSETS = {
  regular: join(root, "node_modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf"),
  medium: join(root, "node_modules/geist/dist/fonts/geist-sans/Geist-Medium.ttf"),
  semibold: join(root, "node_modules/geist/dist/fonts/geist-sans/Geist-SemiBold.ttf"),
  mono: join(root, "node_modules/geist/dist/fonts/geist-mono/GeistMono-Regular.ttf"),
  wordmark: join(
    root,
    "node_modules/@fontsource/grand-hotel/files/grand-hotel-latin-400-normal.woff",
  ),
  logo: join(root, "public/brain_logo_main.png"),
};

const C = {
  ink: "#0F172A",
  body: "#334155",
  muted: "#64748B",
  faint: "#94A3B8",
  line: "#E2E8F0",
  fill: "#F8FAFC",
  brand: "#4F6EF7",
};
const TONES: Record<ReceiptStatus, { fg: string; bg: string }> = {
  paid: { fg: "#047857", bg: "#E6F6EF" },
  partially_refunded: { fg: "#92400E", bg: "#FEF3C7" },
  refunded: { fg: "#475569", bg: "#EEF2F6" },
};

const PAGE = { w: 595.28, h: 841.89 }; // A4 portrait, points
const M = 48;
const L = M;
const R = PAGE.w - M;
const W = R - L;
const BOTTOM = PAGE.h - M;
const GAP = 28; // between sections

const font = (
  doc: Doc,
  name: "regular" | "medium" | "semibold" | "mono" | "wordmark",
  size: number,
  color = C.ink,
) => doc.font(name).fontSize(size).fillColor(color);

/** Small uppercase section label. */
function label(doc: Doc, text: string, x: number, y: number, width?: number) {
  font(doc, "medium", 7.5, C.muted).text(text.toUpperCase(), x, y, {
    characterSpacing: 0.8,
    width,
    lineBreak: false,
  });
  return y + 14;
}

/** Starts a new page when `height` does not fit below `y`; returns where to draw. */
function room(doc: Doc, y: number, height: number) {
  if (y + height <= BOTTOM) return y;
  doc.addPage();
  return M;
}

function divider(doc: Doc, y: number) {
  doc.moveTo(L, y).lineTo(R, y).lineWidth(0.75).strokeColor(C.line).stroke();
}

function badge(doc: Doc, status: ReceiptStatus, text: string, right: number, y: number) {
  const tone = TONES[status];
  font(doc, "semibold", 8.5);
  const w = doc.widthOfString(text) + 26;
  const x = right - w;
  doc.roundedRect(x, y, w, 20, 10).fill(tone.bg);
  doc.circle(x + 11, y + 10, 2.5).fill(tone.fg);
  font(doc, "semibold", 8.5, tone.fg).text(text, x + 17, y + 5.5, { lineBreak: false });
  return y + 20;
}

function header(doc: Doc, r: Receipt, y: number) {
  doc.image(ASSETS.logo, L, y, { width: 34, height: 34 });
  const brand = doc.linearGradient(L + 44, 0, L + 140, 0);
  brand.stop(0, "#2BB3E0").stop(0.5, C.brand).stop(1, "#7C4DEB");
  doc
    .font("wordmark")
    .fontSize(25)
    .fillColor(brand)
    .text("ExamiFy", L + 43, y - 1, { lineBreak: false });
  if (r.business.websiteUrl && r.business.websiteLabel)
    font(doc, "regular", 9, C.muted).text(r.business.websiteLabel, L + 44, y + 29, {
      link: r.business.websiteUrl,
      lineBreak: false,
    });

  const colW = 220;
  font(doc, "semibold", 17).text("Payment Receipt", R - colW, y, { width: colW, align: "right" });
  font(doc, "medium", 9.5, C.body).text(r.number, R - colW, y + 24, {
    width: colW,
    align: "right",
  });
  if (r.dateLabel)
    font(doc, "regular", 9.5, C.muted).text(r.dateLabel, R - colW, y + 38, {
      width: colW,
      align: "right",
    });
  const bottom = y + 62;
  divider(doc, bottom);
  return bottom;
}

function summary(doc: Doc, r: Receipt, y: number) {
  const pad = 20;
  const h = 104;
  y = room(doc, y, h);
  doc.roundedRect(L, y, W, h, 12).fillAndStroke(C.fill, C.line);
  label(doc, r.status === "paid" ? "Amount paid" : "Amount charged", L + pad, y + pad);
  font(doc, "semibold", 30).text(r.total, L + pad, y + 36, { lineBreak: false });
  const sub = [r.currency, r.method && `Paid with ${r.method}`].filter(Boolean).join("  ·  ");
  font(doc, "regular", 9.5, C.muted).text(sub, L + pad, y + 76, { lineBreak: false });

  badge(doc, r.status, r.statusLabel, R - pad, y + pad - 2);
  if (r.refunded && r.net) {
    const colW = 190;
    const x = R - pad - colW;
    const rows: [string, string, boolean][] = [
      ["Refunded", `−${r.refunded}`, false],
      ["Net amount paid", r.net, true],
    ];
    rows.forEach(([k, v, strong], i) => {
      const ry = y + 52 + i * 18;
      font(doc, strong ? "medium" : "regular", 9.5, C.muted).text(k, x, ry, { lineBreak: false });
      font(doc, strong ? "semibold" : "regular", 9.5, strong ? C.ink : C.body).text(v, x, ry, {
        width: colW,
        align: "right",
        lineBreak: false,
      });
    });
  }
  return y + h;
}

/** Label/value pairs in one column. Values wrap within the column. */
function keyValues(doc: Doc, rows: [string, string][], x: number, y: number, w: number) {
  const keyW = 92;
  for (const [k, v] of rows) {
    font(doc, "regular", 9.5, C.body);
    const vh = doc.heightOfString(v, { width: w - keyW });
    font(doc, "regular", 9.5, C.muted).text(k, x, y, { width: keyW, lineBreak: false });
    font(doc, "medium", 9.5).text(v, x + keyW, y, { width: w - keyW, align: "right" });
    y += Math.max(vh, 12) + 7;
  }
  return y;
}

function parties(doc: Doc, r: Receipt, y: number) {
  const colW = (W - 32) / 2;
  const details: [string, string][] = [
    ["Receipt number", r.number],
    ...(r.dateTimeLabel ? [["Payment date", r.dateTimeLabel] as [string, string]] : []),
    ...(r.method ? [["Payment method", r.method] as [string, string]] : []),
  ];
  // Measure first so the section moves to a new page as a whole.
  font(doc, "semibold", 10.5);
  const nameH = r.customer?.name ? doc.heightOfString(r.customer.name, { width: colW }) + 4 : 0;
  font(doc, "regular", 9.5);
  const emailH = r.customer?.email ? doc.heightOfString(r.customer.email, { width: colW }) : 0;
  y = room(doc, y, 14 + Math.max(nameH + emailH, details.length * 20));

  const columns: ((x: number) => number)[] = [];
  if (r.customer)
    columns.push((x) => {
      let cy = label(doc, "Billed to", x, y);
      if (r.customer!.name) {
        font(doc, "semibold", 10.5).text(r.customer!.name, x, cy, { width: colW });
        cy = doc.y + 4;
      }
      if (r.customer!.email) {
        font(doc, "regular", 9.5, C.body).text(r.customer!.email, x, cy, { width: colW });
        cy = doc.y;
      }
      return cy;
    });
  columns.push((x) => keyValues(doc, details, x, label(doc, "Receipt details", x, y), colW));
  // No customer: single-column, no extra gap before the next section.
  const colOffset = r.customer ? colW + 32 : 0;
  const bottom = Math.max(...columns.map((draw, i) => draw(L + i * colOffset)));
  return bottom;
}

function items(doc: Doc, r: Receipt, y: number) {
  const cols = { credits: 70, qty: 44, amount: 110 };
  const pad = 14;
  const descW = W - pad * 2 - cols.credits - cols.qty - cols.amount;
  const xCredits = L + pad + descW;
  const xQty = xCredits + cols.credits;
  const xAmount = xQty + cols.qty;

  font(doc, "medium", 10.5);
  const descH = doc.heightOfString(r.item.description, { width: descW - 12 });
  const rowH = descH + (r.item.detail ? 16 : 0) + 24;
  y = room(doc, y, 14 + 28 + rowH);

  y = label(doc, "Purchase details", L, y);
  doc.roundedRect(L, y, W, 28, 6).fill(C.fill);
  const head = (t: string, x: number, w: number, align: "left" | "right") =>
    font(doc, "medium", 8, C.muted).text(t.toUpperCase(), x, y + 10, {
      width: w,
      align,
      characterSpacing: 0.6,
      lineBreak: false,
    });
  head("Description", L + pad, descW, "left");
  head("Credits", xCredits, cols.credits, "right");
  head("Qty", xQty, cols.qty, "right");
  head("Amount", xAmount, cols.amount, "right");

  const ry = y + 28 + 12;
  font(doc, "medium", 10.5).text(r.item.description, L + pad, ry, { width: descW - 12 });
  if (r.item.detail)
    font(doc, "regular", 9, C.muted).text(r.item.detail, L + pad, doc.y + 3, { width: descW - 12 });
  const cell = (t: string, x: number, w: number) =>
    font(doc, "regular", 10.5, C.body).text(t, x, ry, {
      width: w,
      align: "right",
      lineBreak: false,
    });
  cell(
    r.item.credits === null ? "" : r.item.credits.toLocaleString("en-IN"),
    xCredits,
    cols.credits,
  );
  cell(String(r.item.quantity), xQty, cols.qty);
  font(doc, "medium", 10.5).text(r.item.amount, xAmount, ry, {
    width: cols.amount,
    align: "right",
    lineBreak: false,
  });
  const bottom = y + 28 + rowH;
  divider(doc, bottom);
  return bottom;
}

function breakdown(doc: Doc, r: Receipt, y: number) {
  const w = 240;
  const x = R - w;
  const rows: [string, string][] = [["Total paid", r.total]];
  if (r.refunded && r.net) rows.push(["Refunded", `−${r.refunded}`]);
  const final: [string, string] = r.refunded && r.net ? ["Net amount paid", r.net] : rows.pop()!;
  y = room(doc, y, rows.length * 20 + 36);
  for (const [k, v] of rows) {
    font(doc, "regular", 9.5, C.muted).text(k, x, y, { lineBreak: false });
    font(doc, "regular", 9.5, C.body).text(v, x, y, { width: w, align: "right", lineBreak: false });
    y += 20;
  }
  doc.moveTo(x, y).lineTo(R, y).lineWidth(0.75).strokeColor(C.line).stroke();
  y += 10;
  font(doc, "semibold", 11).text(final[0], x, y, { lineBreak: false });
  font(doc, "semibold", 11).text(final[1], x, y, { width: w, align: "right", lineBreak: false });
  return y + 16;
}

function references(doc: Doc, r: Receipt, y: number) {
  if (!r.references.length && !r.invoiceUrl) return y;
  const colW = (W - 32) / 2;
  const cellH = (v: string) => {
    font(doc, "mono", 8.5);
    return 12 + doc.heightOfString(v, { width: colW }) + 10;
  };
  const pairs: (typeof r.references)[] = [];
  for (let i = 0; i < r.references.length; i += 2) pairs.push(r.references.slice(i, i + 2));
  const total = pairs.reduce((h, p) => h + Math.max(...p.map((c) => cellH(c.value))), 0);
  y = room(doc, y, 14 + total + (r.invoiceUrl ? 18 : 0));

  y = label(doc, "Transaction details", L, y);
  for (const pair of pairs) {
    pair.forEach((c, i) => {
      const x = L + i * (colW + 32);
      font(doc, "regular", 8, C.muted).text(c.label, x, y, { lineBreak: false });
      font(doc, "mono", 8.5, C.body).text(c.value, x, y + 12, { width: colW });
    });
    y += Math.max(...pair.map((c) => cellH(c.value)));
  }
  if (r.invoiceUrl) {
    font(doc, "medium", 9, C.brand).text("View Razorpay invoice  →", L, y, {
      link: r.invoiceUrl,
      lineBreak: false,
    });
    y += 18;
  }
  return y;
}

function footer(doc: Doc, r: Receipt, y: number) {
  const h = 66;
  // Sit at the bottom of the page when there is room, otherwise below the content.
  y = Math.max(y + GAP, BOTTOM - h);
  if (y + h > BOTTOM) {
    doc.addPage();
    y = BOTTOM - h;
  }
  divider(doc, y);
  y += 16;
  font(doc, "semibold", 10).text(`Thank you for choosing ${r.business.name}.`, L, y, {
    lineBreak: false,
  });
  y += 16;
  const parts: { text: string; link?: string }[] = [];
  if (r.business.supportEmail)
    parts.push(
      { text: "Questions? Email " },
      { text: r.business.supportEmail, link: `mailto:${r.business.supportEmail}` },
    );
  if (r.business.websiteUrl && r.business.websiteLabel) {
    if (parts.length) parts.push({ text: "  ·  " });
    parts.push({ text: r.business.websiteLabel, link: r.business.websiteUrl });
  }
  if (parts.length) {
    doc.text("", L, y, { lineBreak: false, continued: true });
    parts.forEach((p, i) =>
      font(doc, "regular", 9, p.link ? C.brand : C.muted).text(p.text, {
        link: p.link ?? null,
        continued: i < parts.length - 1,
        lineBreak: false,
      }),
    );
    y += 15;
  }
  font(doc, "regular", 8, C.faint).text(
    "This is a computer-generated payment receipt and does not require a signature.",
    L,
    y,
    { lineBreak: false },
  );
}

export function renderReceiptPdf(r: Receipt): Promise<ArrayBuffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: M,
    info: {
      Title: `${r.business.name} payment receipt ${r.number}`,
      Author: r.business.name,
      Subject: "Payment receipt",
    },
  });
  doc.registerFont("regular", ASSETS.regular);
  doc.registerFont("medium", ASSETS.medium);
  doc.registerFont("semibold", ASSETS.semibold);
  doc.registerFont("mono", ASSETS.mono);
  doc.registerFont("wordmark", ASSETS.wordmark);
  const pdf = arrayBuffer(doc);

  let y = header(doc, r, M);
  y = summary(doc, r, y + GAP);
  y = parties(doc, r, y + GAP);
  y = items(doc, r, y + GAP);
  y = breakdown(doc, r, y + 16);
  y = references(doc, r, y + GAP);
  footer(doc, r, y);
  doc.end();
  return pdf;
}
