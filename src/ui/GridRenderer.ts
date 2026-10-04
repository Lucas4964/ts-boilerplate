export interface GridViewport {
  scale: number;
  dpr: number;
  step: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Draws in world space; the caller owns the pan/zoom transform. */
export class GridRenderer {
  private tile: HTMLCanvasElement | null = null;
  private pattern: CanvasPattern | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private scale = NaN;
  private dpr = NaN;
  private step = NaN;

  draw(ctx: CanvasRenderingContext2D, view: GridViewport): void {
    const { scale, dpr, step, left, top, width, height } = view;
    if (step * scale < 6) return;

    if (this.context !== ctx || this.scale !== scale || this.dpr !== dpr || this.step !== step) {
      this.context = ctx;
      this.scale = scale;
      this.dpr = dpr;
      this.step = step;
      this.pattern = this.createPattern(ctx, scale, dpr, step);
    }

    ctx.save();
    if (this.pattern) {
      ctx.fillStyle = this.pattern;
      ctx.fillRect(left, top, width, height);
    } else {
      ctx.fillStyle = "#161616";
      const dot = 1 / scale;
      for (let x = Math.floor(left / step) * step; x <= left + width; x += step) {
        for (let y = Math.floor(top / step) * step; y <= top + height; y += step) {
          ctx.fillRect(x, y, dot, dot);
        }
      }
    }
    ctx.restore();
  }

  private createPattern(ctx: CanvasRenderingContext2D, scale: number, dpr: number, step: number): CanvasPattern | null {
    this.tile ??= document.createElement("canvas");
    const size = Math.ceil(step * scale * dpr);
    this.tile.width = this.tile.height = size;
    const tileCtx = this.tile.getContext("2d");
    if (!tileCtx) return null;

    // Map the integer-sized texture back to exactly one world-grid interval.
    // Its dot then occupies one CSS pixel, even at fractional zoom and DPR.
    const worldPerPixel = step / size;
    const dot = 1 / (scale * worldPerPixel);
    tileCtx.fillStyle = "#161616";
    tileCtx.fillRect(0, 0, dot, dot);
    const pattern = ctx.createPattern(this.tile, "repeat");
    if (!pattern || typeof pattern.setTransform !== "function") return null;
    pattern.setTransform({ a: worldPerPixel, b: 0, c: 0, d: worldPerPixel, e: 0, f: 0 });
    return pattern;
  }
}
