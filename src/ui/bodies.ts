/** Bodies of the passive elements, drawn along the x axis from `x`, `len` long. */

export function drawZigzag(ctx: CanvasRenderingContext2D, x: number, len: number, hs: number): void {
  ctx.beginPath();
  ctx.moveTo(x, 0);
  for (let i = 0; i < 4; i++) {
    ctx.lineTo(x + ((1 + 4 * i) * len) / 16, hs);
    ctx.lineTo(x + ((3 + 4 * i) * len) / 16, -hs);
  }
  ctx.lineTo(x + len, 0);
  ctx.stroke();
}

// Falstad's CircuitElm.drawCoil: ceil(len/11) tangent semicircles, on the −y side.
const coilLoops = (len: number): number => Math.ceil(len / 11);
export const coilRadius = (len: number): number => len / (2 * coilLoops(len));
export function drawCoil(ctx: CanvasRenderingContext2D, x: number, len: number): void {
  const loops = coilLoops(len);
  ctx.lineCap = "round";
  for (let loop = 0; loop < loops; loop++) {
    ctx.beginPath();
    ctx.moveTo(x + (len * loop) / loops, 0);
    ctx.arc(x + (len * (loop + 0.5)) / loops, 0, coilRadius(len), Math.PI, Math.PI * 2);
    ctx.lineTo(x + (len * (loop + 1)) / loops, 0);
    ctx.stroke();
  }
}

export function drawPlates(ctx: CanvasRenderingContext2D, x: number, len: number, hs: number): void {
  for (const at of [x, x + len]) {
    ctx.beginPath();
    ctx.moveTo(at, -hs);
    ctx.lineTo(at, hs);
    ctx.stroke();
  }
}
