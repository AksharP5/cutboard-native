import { newElement, newArrowElement, getElementAbsoluteCoords } from "@excalidraw/element";
import { arrayToMap } from "@excalidraw/common";
import { generateRoughOptions } from "@excalidraw/element/shape";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { rough } from "@excalidraw/sloppy";

const box = newElement({ type: "rectangle", x: 10, y: 20, width: 100, height: 50 });
console.log(getElementAbsoluteCoords(box, arrayToMap([box])));
console.log(Object.keys(getDefaultAppState()).length, typeof generateRoughOptions, typeof rough, typeof newArrowElement);
