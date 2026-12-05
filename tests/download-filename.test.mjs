// Node unit checks for the standardized download filename (src/lib/download-filename.ts).
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDownloadFilename, resolveExtension, safeDownloadName, siblingIndex, slugifySegment,
} from "../src/lib/download-filename.ts";

test("normal names → student-document.ext", () => {
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "Class 10th Marksheet", fileName: "IMG_20261205_103455.pdf" }), "prags-class-10th-marksheet.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "Student Passport", fileName: "scan01.pdf" }), "prags-student-passport.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "NEET Scorecard", fileName: "score.pdf" }), "prags-neet-scorecard.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "TT Copy", fileName: "x.pdf" }), "prags-tt-copy.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags Kumar Sharma", documentName: "Flight Ticket", fileName: "t.pdf" }), "prags-kumar-sharma-flight-ticket.pdf");
});

test("special characters are stripped, separators collapse to single hyphens", () => {
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "Mother's Aadhaar Card (Front)", fileName: "a.jpg" }), "prags-mothers-aadhaar-card-front.jpg");
  assert.equal(buildDownloadFilename({ studentName: "  Ana  Lúcia ", documentName: "Birth / Medical & Police, Cert__2", fileName: "a.pdf" }), "ana-lucia-birth-medical-police-cert-2.pdf");
  assert.equal(slugifySegment("--Hello__World--"), "hello-world");
  assert.equal(slugifySegment("O’Brien"), "obrien");
});

test("extension is preserved in lowercase, with path and MIME fallbacks", () => {
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "Visa", fileName: "VISA.PDF" }), "prags-visa.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "Photo", fileName: "Photo.JPEG" }), "prags-photo.jpeg");
  assert.equal(resolveExtension(null, "abc/9f1c0d2e-1111-2222-3333-444455556666-scan.PNG"), "png");
  assert.equal(resolveExtension("no-extension", null, "application/pdf"), "pdf");
  assert.equal(resolveExtension(null, null, "image/webp"), "webp");
  assert.equal(resolveExtension(null, null, null), "bin");
});

test("missing document type falls back to the sanitized original basename", () => {
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: "", fileName: "IMG_2026 (1).PDF" }), "prags-img-2026-1.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags", documentName: null, storagePath: "s/refunds/9f1c0d2e-1111-2222-3333-444455556666-bank-slip.pdf" }), "prags-bank-slip.pdf");
  assert.equal(buildDownloadFilename({ studentName: "", documentName: "Visa", fileName: "v.pdf" }), "student-visa.pdf");
  assert.equal(buildDownloadFilename({ studentName: "Prags", fileName: "!!!.pdf" }), "prags-document.pdf");
});

test("multi-file collisions get -2, -3; older versions get a version suffix", () => {
  const base = { studentName: "Prags", documentName: "10th Marksheet", fileName: "a.pdf" };
  assert.equal(buildDownloadFilename({ ...base, index: 1 }), "prags-10th-marksheet.pdf");
  assert.equal(buildDownloadFilename({ ...base, index: 2 }), "prags-10th-marksheet-2.pdf");
  assert.equal(buildDownloadFilename({ ...base, index: 3 }), "prags-10th-marksheet-3.pdf");
  assert.equal(buildDownloadFilename({ ...base, index: 2, suffix: "v1" }), "prags-10th-marksheet-2-v1.pdf");

  const files = [{ id: "b", at: "2026-12-02" }, { id: "a", at: "2026-12-01" }, { id: "c", at: "2026-12-03" }];
  const order = (x, y) => x.at.localeCompare(y.at);
  assert.deepEqual(files.map((f) => siblingIndex(files, (s) => s.id === f.id, order)), [2, 1, 3]);
  const names = files.map((f) => buildDownloadFilename({ ...base, index: siblingIndex(files, (s) => s.id === f.id, order) }));
  assert.equal(new Set(names).size, files.length);
});

test("server guard keeps client names to one safe stem.ext", () => {
  assert.equal(safeDownloadName("../../etc/Pass\"wd.PDF"), "passwd.pdf");
  assert.equal(safeDownloadName("prags-neet-scorecard.pdf"), "prags-neet-scorecard.pdf");
  assert.equal(safeDownloadName(""), null);
});
