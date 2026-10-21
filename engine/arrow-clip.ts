type Rect = [number, number, number, number];
type Translation = { x: number; y: number };
type CapturedRect = { bounds: Rect; translation: Translation };

/** Capture only the source arrow's outer-minus-label clip, leaving its vectors uncut. */
export function renderArrowWithoutHole(
  context: CanvasRenderingContext2D,
  viewport: { x: number; y: number; width: number; height: number },
  draw: () => void,
  body?: { angle: number; localCorrection: [number, number] },
): Rect | null {
  const descriptors = new Map<keyof CanvasRenderingContext2D, PropertyDescriptor | undefined>();
  let rectangles: CapturedRect[] = [], captured: Rect | null = null, invalid = false, otherPath = false;
  const bodyState: { phase: "before-clip" | "rotation" | "translation" | "drawing" } = { phase: "before-clip" };
  if (body && ![body.angle, ...body.localCorrection].every(Number.isFinite)) invalid = true;
  function replace(name: keyof CanvasRenderingContext2D, value: (...args: never[]) => unknown) {
    descriptors.set(name, Object.getOwnPropertyDescriptor(context, name));
    Object.defineProperty(context, name, { configurable: true, writable: true, value });
  }
  function contains(outer: Rect, inner: Rect) {
    return inner[0] >= outer[0] && inner[1] >= outer[1]
      && inner[0] + inner[2] <= outer[0] + outer[2] && inner[1] + inner[3] <= outer[1] + outer[3];
  }
  try {
    const beginPath = context.beginPath, rect = context.rect, clip = context.clip;
    if (body) {
      const rotate = context.rotate, translate = context.translate;
      replace("rotate", (angle: number) => {
        if (invalid || !captured || bodyState.phase !== "rotation" || angle !== body.angle) {
          invalid = true;
          return rotate.call(context, angle);
        }
        rotate.call(context, angle);
        translate.call(context, ...body.localCorrection);
        bodyState.phase = "translation";
      });
      replace("translate", (x: number, y: number) => {
        if (captured) {
          if (bodyState.phase !== "translation" || ![x, y].every(Number.isFinite)) invalid = true;
          else bodyState.phase = "drawing";
        }
        translate.call(context, x, y);
      });
      for (const name of ["scale", "transform", "setTransform", "resetTransform", "save", "restore"] as const) {
        const original = context[name];
        replace(name, (...args: unknown[]) => {
          if (captured && (bodyState.phase !== "drawing" || name !== "save" && name !== "restore")) invalid = true;
          return Reflect.apply(original, context, args);
        });
      }
    }
    replace("beginPath", () => {
      if (body && captured && bodyState.phase !== "drawing") invalid = true;
      rectangles = []; otherPath = false; beginPath.call(context);
    });
    replace("rect", (x: number, y: number, width: number, height: number) => {
      const { a, b, c, d, e, f } = context.getTransform();
      if (body && captured && bodyState.phase !== "drawing" || ![x, y, width, height, a, b, c, d, e, f].every(Number.isFinite)
        || width <= 0 || height <= 0 || a !== 1 || b !== 0 || c !== 0 || d !== 1) invalid = true;
      rectangles.push({ bounds: [x + e, y + f, width, height], translation: { x: e, y: f } });
      rect.call(context, x, y, width, height);
    });
    for (const name of ["moveTo", "lineTo", "bezierCurveTo", "quadraticCurveTo", "arc", "arcTo", "ellipse", "roundRect", "closePath"] as const) {
      const original = context[name];
      if (!original) continue;
      replace(name, (...args: unknown[]) => {
        if (body && captured && bodyState.phase !== "drawing") invalid = true;
        otherPath = true;
        return Reflect.apply(original, context, args);
      });
    }
    for (const name of ["fill", "stroke", "drawImage", "fillRect", "strokeRect", "fillText", "strokeText"] as const) {
      const original = context[name];
      replace(name, (...args: unknown[]) => {
        if (!captured || body && bodyState.phase !== "drawing") invalid = true;
        return Reflect.apply(original, context, args);
      });
    }
    replace("clip", (...args: unknown[]) => {
      const [outer, hole] = rectangles;
      if (invalid || captured || otherPath || args.length !== 1 || args[0] !== "evenodd" || rectangles.length !== 2 || !outer || !hole
        || outer.translation.x !== hole.translation.x || outer.translation.y !== hole.translation.y
        || !contains(outer.bounds, hole.bounds) || !contains(outer.bounds, [0, 0, viewport.width, viewport.height])) {
        invalid = true;
        return Reflect.apply(clip, context, args);
      }
      captured = [hole.bounds[0] + viewport.x, hole.bounds[1] + viewport.y, hole.bounds[2], hole.bounds[3]];
      bodyState.phase = "rotation";
    });
    draw();
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(context, name, descriptor);
      else Reflect.deleteProperty(context, name);
    }
  }
  return invalid || body && bodyState.phase !== "drawing" ? null : captured;
}
