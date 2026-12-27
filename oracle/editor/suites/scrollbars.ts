import { getNormalizedZoom } from "../../../scene/normalize";
import { API } from "../../helpers/api";
import type { Case } from "../recorder";

const setup = () => ({
  elements: [API.createElement({ type: "rectangle", x: -700, y: -450, width: 2800, height: 1800 })],
});

export const cases: Case[] = [
  {
    name: "drag the horizontal scrollbar with the rectangle tool, then draw",
    scrollbars: true,
    setup,
    async script(r) {
      await r.tool("rectangle");
      await r.drag([[700, 893], [740, 860], [800, 810]]);
      await r.drag([[400, 400], [490, 480]]);
      await r.press("z", { mods: "ctrl" });
    },
  },
  {
    name: "drag the vertical scrollbar off its track and back at double zoom",
    scrollbars: true,
    setup,
    async script(r) {
      await r.setState({ zoom: { value: getNormalizedZoom(2) } });
      await r.drag([[1393, 300], [1300, 370], [1240, 320]]);
    },
  },
  {
    name: "the scrollbar follows a selected drawing as the viewport passes its edge",
    scrollbars: true,
    setup,
    async script(r) {
      await r.press("a", { mods: "ctrl" });
      await r.drag([[700, 893], [1100, 870], [1160, 865], [1120, 880]]);
    },
  },
];
