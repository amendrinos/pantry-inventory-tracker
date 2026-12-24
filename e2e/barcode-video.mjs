// Makes a short fake camera recording of a barcode, so the scanner can be tested without a camera.
import { writeFile } from "node:fs/promises";

const LEFT_ODD = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const PARITY = ["OOOOOO", "OOEOEE", "OOEEOE", "OOEEEO", "OEOOEE", "OEEOOE", "OEEEOO", "OEOEOE", "OEOEEO", "OEEOEO"];
const invert = (s) => s.replace(/[01]/g, (b) => (b === "1" ? "0" : "1"));
const reverse = (s) => [...s].reverse().join("");

/** The bars of an EAN-13 barcode ("1" is black). A 12-digit UPC-A is the same thing with a leading 0. */
export function ean13(digits) {
  const d = digits.padStart(13, "0");
  const sum = [...d.slice(0, 12)].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  if ((10 - (sum % 10)) % 10 !== Number(d[12])) throw new Error("bad check digit: " + d);
  const right = (n) => invert(LEFT_ODD[n]);
  const left = [...d.slice(1, 7)].map((c, i) => (PARITY[d[0]][i] === "O" ? LEFT_ODD[c] : reverse(right(Number(c))))).join("");
  return "101" + left + "01010" + [...d.slice(7)].map((c) => right(Number(c))).join("") + "101";
}

/** Write a .y4m video: each barcode is held in view, then taken away (unless `hold`). */
export async function barcodeVideo(path, codes, { hold = false } = {}) {
  const [W, H, FPS] = [640, 480, 10];
  const uv = Buffer.alloc((W * H) / 2, 128);
  const frame = (code) => {
    const y = Buffer.alloc(W * H, 200);
    if (code) {
      const bars = ean13(code);
      const px = 4;
      const x0 = Math.round((W - bars.length * px) / 2);
      for (let r = 130; r < 350; r++) {
        y.fill(245, r * W + x0 - 40, r * W + x0 + bars.length * px + 40);
        [...bars].forEach((b, i) => b === "1" && y.fill(25, r * W + x0 + i * px, r * W + x0 + (i + 1) * px));
      }
    }
    return Buffer.concat([Buffer.from("FRAME\n"), y, uv]);
  };
  const out = [Buffer.from(`YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`)];
  for (const code of codes) {
    const on = frame(code);
    const off = frame("");
    for (let i = 0; i < 1.5 * FPS; i++) out.push(on);
    for (let i = 0; !hold && i < 2.5 * FPS; i++) out.push(off);
  }
  await writeFile(path, Buffer.concat(out));
}
