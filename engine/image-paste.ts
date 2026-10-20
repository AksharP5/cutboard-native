import { positionElementsOnGrid, type AppState, type ExcalidrawImageElement } from "./upstream";

/** Native host policy from pinned App.tsx getImageNaturalDimensions/insertImages.
 * File decoding and frame-at-cursor assignment happen before this pure layout. */
export function layoutPastedImages(input: {
  images: readonly { element: ExcalidrawImageElement; naturalWidth: number; naturalHeight: number }[];
  appState: Pick<AppState, "height" | "zoom">;
  point: { x: number; y: number };
}) {
  const { images, appState, point } = input;
  const padding = 50 / appState.zoom.value;
  const placeholders = positionElementsOnGrid(images.map(({ element }) => ({ ...element })), point.x, point.y, padding);
  const minHeight = Math.max(appState.height - 120, 160);
  const maxHeight = Math.min(minHeight, Math.floor(appState.height * 0.5) / appState.zoom.value);
  const initialized = placeholders.map((element, index) => {
    const { naturalWidth, naturalHeight } = images[index]!;
    const height = Math.min(naturalHeight, maxHeight);
    const width = height * (naturalWidth / naturalHeight);
    return Object.assign(element, {
      x: element.x + element.width / 2 - width / 2,
      y: element.y + element.height / 2 - height / 2,
      width, height, crop: null,
    });
  });
  return positionElementsOnGrid(initialized, point.x, point.y, padding);
}
