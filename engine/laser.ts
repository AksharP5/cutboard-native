import { easeOut } from "@excalidraw/common";
import { LaserPointer } from "@excalidraw/laser-pointer";

/** Native host of the pinned LaserTrails geometry and one-second decay. */
export class NativeLaser {
  private current: LaserPointer | undefined;
  private past: LaserPointer[] = [];
  constructor(private readonly now = () => performance.now()) {}

  start(x: number, y: number) {
    if (this.current) this.end();
    // Keep these host options aligned with upstream laserTrails.getTrailOptions.
    this.current = new LaserPointer({
      simplify: 0, streamline: 0.4,
      sizeMapping: ({ pressure, totalLength, currentIndex }) => {
        const time = Math.max(0, 1 - (this.now() - pressure) / 1000);
        const length = (50 - Math.min(50, totalLength - currentIndex)) / 50;
        return Math.min(easeOut(length), easeOut(time));
      },
    });
    this.add(x, y);
  }

  add(x: number, y: number) { this.current?.addPoint([x, y, this.now()]); }

  end() {
    if (!this.current) return;
    this.current.close();
    this.current.options.keepHead = false;
    this.past.push(this.current);
    this.current = undefined;
  }

  clear() { this.current = undefined; this.past = []; }

  frame(zoom: number) {
    const outlines: [number, number][][] = [];
    this.past = this.past.filter(trail => {
      const outline = trail.getStrokeOutline(trail.options.size / zoom);
      if (!outline.length) return false;
      outlines.push(outline.map(([x, y]) => [x, y]));
      return true;
    });
    if (this.current) {
      const outline = this.current.getStrokeOutline(this.current.options.size / zoom);
      if (outline.length) outlines.push(outline.map(([x, y]) => [x, y]));
    }
    return { active: !!this.current || this.past.length > 0, outlines };
  }
}
