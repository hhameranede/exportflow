import assert from "node:assert/strict";
import test from "node:test";
import { consumePdfTextStream } from "../src/core/pdf-parser.js";
function makeReader(items) {
  let read = false;
  return { async read() { if (read) return { done: true }; read = true; return { done: false, value: { items } }; } };
}
test("PDF text extraction inserts spaces between geometrically separated text runs", async () => {
  const result = await consumePdfTextStream(makeReader([
    { str: "Hello", width: 25, height: 10, dir: "ltr", transform: [10, 0, 0, 10, 10, 100] },
    { str: "world", width: 25, height: 10, dir: "ltr", transform: [10, 0, 0, 10, 39, 100] },
    { str: "again", width: 25, height: 10, dir: "ltr", transform: [10, 0, 0, 10, 10, 85] },
  ]), { maxTextItems: 10, maxOutputCharacters: 100 });
  assert.equal(result.text, "Hello world\nagain");
  assert.equal(result.truncated, false);
});
test("PDF text extraction does not add a duplicate separator after explicit line ends", async () => {
  const result = await consumePdfTextStream(makeReader([
    { str: "First", width: 20, height: 10, dir: "ltr", hasEOL: true, transform: [10, 0, 0, 10, 10, 100] },
    { str: "Second", width: 30, height: 10, dir: "ltr", transform: [10, 0, 0, 10, 10, 85] },
  ]), { maxTextItems: 10, maxOutputCharacters: 100 });
  assert.equal(result.text, "First\nSecond");
});
test("PDF text extraction leaves RTL runs untouched rather than guessing their spacing", async () => {
  const result = await consumePdfTextStream(makeReader([
    { str: "مرحبا", width: 25, height: 10, dir: "rtl", transform: [10, 0, 0, 10, 50, 100] },
    { str: "بكم", width: 15, height: 10, dir: "rtl", transform: [10, 0, 0, 10, 20, 100] },
  ]), { maxTextItems: 10, maxOutputCharacters: 100 });
  assert.equal(result.text, "مرحبابكم");
});
