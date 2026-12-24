/** Pictures in SVG that try out one thing each, for `render-pixels.ts`. All are 200 x 150. */
const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const box = (inside: string, attributes = 'width="200" height="150" viewBox="0 0 200 150"') => `<svg ${NS} ${attributes}>${inside}</svg>`;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAIUlEQVR4nGN4YGgIQeabfCGIgTghmbprEPT/ijUEEScEANsdNadut2rAAAAAAElFTkSuQmCC";
const STOPS = '<stop offset="0" stop-color="#e03131"/><stop offset="0.5" stop-color="#ffd43b"/><stop offset="1" stop-color="#1971c2"/>';
const CLEAR = '<stop offset="0" stop-color="#1971c2"/><stop offset="100%" stop-color="#1971c2" stop-opacity="0"/>';

export const svgPictures: Record<string, string> = {
  shapes: box(`<rect x="10" y="10" width="50" height="40" fill="tomato"/><rect x="70" y="10" width="50" height="40" rx="10" fill="#4dabf7" stroke="black"/>
    <rect x="130" y="10" width="50" height="40" rx="30" ry="8" fill="none" stroke="green" stroke-width="3"/>
    <circle cx="35" cy="80" r="22" fill="gold" stroke="#333" stroke-width="2"/><ellipse cx="95" cy="80" rx="28" ry="15" fill="rgb(40 200 90 / 50%)"/>
    <line x1="130" y1="65" x2="180" y2="95" stroke="purple" stroke-width="4" stroke-linecap="round"/>
    <polyline points="10,140 30,110 50,140 70,110" fill="none" stroke="navy" stroke-width="3" stroke-linejoin="bevel"/>
    <polygon points="100,110 120,145 80,145" fill="orange"/><path d="M130 140 c10 -40 30 -40 40 0 z M145 135 h10 v-10 h-10 z" fill-rule="evenodd"/>`),
  paths: box(`<g fill="none" stroke="#222" stroke-width="2"><path d="M10 40Q40 0 70 40T130 40"/><path d="M10 80 C 30 50,50 110,70 80 S 110 50 130 80"/>
    <path d="M10,120a20,10 30 1 0 40,0a20,10 30 0 1 40,0"/><path d="M150 20A30 30 0 0 1 150 80L150 50zM140 100l20.5.5-10-10-5e-1 30.25"/>
    <path d="m170 100 10 10 10 -10H170V140z"/></g>`),
  dashes: box(`<g stroke="black" stroke-width="6"><path d="M10 20H190" stroke-dasharray="20 10"/><path d="M10 45H190" stroke-dasharray="20,10,5"/>
    <path d="M10 70H190" stroke-dasharray="1 12" stroke-linecap="round"/><path d="M10 95H190" stroke-dasharray="10%" stroke-dashoffset="12"/>
    <circle cx="60" cy="125" r="15" fill="none" stroke-width="3" stroke-dasharray="4"/><path d="M120 140l20 -30 20 30" fill="none" stroke-linejoin="miter" stroke-miterlimit="1.2"/></g>`),
  transforms: box(`<g transform="translate(60 50) rotate(20)"><rect width="40" height="30" fill="teal"/><g transform="scale(.5,1.5) skewX(20)"><rect x="60" width="40" height="30" fill="crimson"/></g></g>
    <rect width="30" height="20" fill="#845ef7" transform="rotate(45,150,40) translate(140,30)"/><rect width="30" height="20" fill="#f76707" transform="matrix(1 .3 -.4 1 40 110)"/>
    <rect width="30" height="20" x="100" y="100" fill="#2b8a3e" style="transform: rotate(10deg)"/>`),
  css: box(`<style>/* note */ .a { fill: #2f9e44; stroke: black } #b, .c rect { fill: rgba(224,49,49,.6) } g > circle { fill: blue } rect.a.d { stroke-width: 5px } .e{fill:red!important}</style>
    <rect class="a" x="10" y="10" width="40" height="40" fill="red"/><rect class="a d" x="60" y="10" width="40" height="40"/><rect id="b" x="110" y="10" width="40" height="40"/>
    <g class="c"><rect x="10" y="70" width="40" height="40"/><circle cx="90" cy="90" r="20"/><rect x="120" y="70" width="40" height="40" style="fill:#fab005;opacity:.7"/></g>
    <rect class="e" x="170" y="70" width="20" height="40" style="fill:blue"/>`),
  "linear gradients": box(`<defs><linearGradient id="a">${STOPS}</linearGradient><linearGradient id="b" x1="0" y1="0" x2="0" y2="1">${CLEAR}</linearGradient>
    <linearGradient id="c" gradientUnits="userSpaceOnUse" x1="110" y1="80" x2="130" y2="100" spreadMethod="reflect">${STOPS}</linearGradient>
    <linearGradient id="d" xlink:href="#a" x2=".3" spreadMethod="repeat"/><linearGradient id="e" href="#a" gradientTransform="rotate(45 .5 .5)"/></defs>
    <rect x="10" y="10" width="80" height="50" fill="url(#a)"/><rect x="100" y="10" width="80" height="50" fill="url(#b)"/><circle cx="50" cy="105" r="35" fill="url(#e)"/>
    <rect x="100" y="70" width="50" height="60" fill="url(#c)"/><rect x="155" y="70" width="40" height="60" fill="url(#d)"/>`),
  "radial gradients": box(`<defs><radialGradient id="a">${STOPS}</radialGradient><radialGradient id="b" cx=".3" cy=".3" r=".6">${CLEAR}</radialGradient>
    <radialGradient id="c" fx=".25" fy=".3">${STOPS}</radialGradient><radialGradient id="d" gradientUnits="userSpaceOnUse" cx="150" cy="110" r="30">${STOPS}</radialGradient></defs>
    <circle cx="45" cy="40" r="35" fill="url(#a)"/><rect x="90" y="10" width="100" height="60" fill="url(#b)"/><circle cx="50" cy="112" r="35" fill="url(#c)"/><rect x="110" y="80" width="80" height="60" fill="url(#d)"/>`),
  "gradient strokes": box(`<defs><linearGradient id="a">${STOPS}</linearGradient></defs><circle cx="60" cy="75" r="40" fill="none" stroke="url(#a)" stroke-width="14"/>
    <path d="M120 30L180 120" stroke="url(#a)" stroke-width="10"/><rect x="120" y="90" width="30" height="30" fill="url(#missing) green"/><rect x="155" y="20" width="30" height="30" fill="url(#missing)"/>`),
  clips: box(`<defs><clipPath id="a"><circle cx="50" cy="50" r="35"/><rect x="60" y="60" width="40" height="40"/></clipPath><clipPath id="b" clipPathUnits="objectBoundingBox"><path d="M.5 0L1 1H0z"/></clipPath>
    <clipPath id="c"><text x="105" y="135" font-family="Liberation Sans" font-size="40" font-weight="400">Cut</text></clipPath></defs>
    <rect width="110" height="110" fill="#e64980" clip-path="url(#a)"/><rect x="120" y="10" width="70" height="70" fill="#7950f2" clip-path="url(#b)"/>`),
  masks: box(`<defs><linearGradient id="g"><stop stop-color="white"/><stop offset="1" stop-color="black"/></linearGradient><mask id="a"><rect width="200" height="150" fill="url(#g)"/></mask>
    <mask id="b" maskContentUnits="objectBoundingBox"><circle cx=".5" cy=".5" r=".4" fill="white"/><circle cx=".5" cy=".5" r=".2" fill="black"/></mask></defs>
    <rect x="10" y="10" width="180" height="50" fill="#c2255c" mask="url(#a)"/><rect x="20" y="70" width="70" height="70" fill="#087f5b" mask="url(#b)"/>`),
  patterns: box(`<defs><pattern id="a" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="#ff8787"/><circle cx="15" cy="15" r="4" fill="#228be6"/></pattern>
    <pattern id="b" width=".25" height=".25" viewBox="0 0 10 10"><path d="M0 10L10 0" stroke="black"/></pattern>
    <pattern id="c" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="8" fill="#40c057"/></pattern></defs>
    <rect x="5" y="5" width="90" height="65" fill="url(#a)" stroke="black"/><rect x="105" y="5" width="80" height="60" fill="url(#b)"/><ellipse cx="80" cy="110" rx="70" ry="30" fill="url(#c)"/>`),
  uses: box(`<defs><g id="a"><rect width="20" height="20"/><circle cx="30" cy="10" r="8" fill="red"/></g><symbol id="s" viewBox="0 0 10 10"><path d="M0 0L10 5L0 10z"/></symbol></defs>
    <use href="#a" x="10" y="10" fill="blue"/><use xlink:href="#a" transform="translate(80 10) scale(2)" fill="green"/><use href="#s" x="10" y="70" width="50" height="50" fill="purple"/>
    <use href="#s" x="80" y="70" width="80" height="30"/><svg x="130" y="105" width="60" height="40" viewBox="0 0 30 30" preserveAspectRatio="xMinYMax slice"><rect width="30" height="30" fill="#ffe066"/><circle cx="15" cy="15" r="15"/></svg>`),
  markers: box(`<defs><marker id="a" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto"><path d="M0,0L0,6L9,3z" fill="#d6336c"/></marker>
    <marker id="d" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4"><circle cx="5" cy="5" r="5" fill="#1c7ed6"/></marker>
    <marker id="r" markerWidth="8" markerHeight="8" refX="4" refY="4" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M0 0L8 4L0 8z"/></marker></defs>
    <path d="M20 30H120" stroke="black" stroke-width="2" marker-end="url(#a)"/><polyline points="20,60 60,90 100,60 140,90" fill="none" stroke="gray" stroke-width="2" marker-start="url(#d)" marker-mid="url(#d)" marker-end="url(#a)"/>
    <path d="M20 120C60 80 100 150 160 120" fill="none" stroke="black" marker-start="url(#r)" marker-end="url(#r)"/>`),
  text: box(`<g font-family="Liberation Sans, sans-serif" font-size="18"><text x="10" y="25">Plain text</text><text x="100" y="50" text-anchor="middle" fill="crimson">middle</text>
    <text x="190" y="75" text-anchor="end">end <tspan fill="blue">of</tspan> it</text><text x="10" y="100">a<tspan x="60" dy="10">moved</tspan><tspan dx="5">on</tspan></text>
    <text x="10" y="140" opacity=".5" font-size="24px">  faded   text  </text></g>`),
  images: box(`<image href="${PNG}" x="10" y="10" width="60" height="60"/><image xlink:href="${PNG}" x="80" y="10" width="100" height="40" preserveAspectRatio="none"/>
    <image href="${PNG}" x="80" y="60" width="100" height="40"/><image href="${PNG}" x="10" y="90" width="50" height="50" image-rendering="pixelated" opacity=".5"/>`),
  opacity: box(`<g opacity=".5"><rect x="10" y="10" width="80" height="80" fill="red"/><rect x="50" y="50" width="80" height="80" fill="blue"/></g>
    <g fill-opacity=".5"><rect x="100" y="10" width="50" height="50"/><rect x="130" y="30" width="50" height="50" fill="green" stroke="black" stroke-opacity=".3" stroke-width="8"/></g>
    <rect x="140" y="100" width="40" height="40" fill="#0b728580" display="inline"/><rect x="10" y="100" width="40" height="40" visibility="hidden"/><rect x="10" y="120" width="40" height="40" display="none"/>`),
  "view box": box('<rect width="100" height="100" fill="#dee2e6"/><circle cx="50" cy="50" r="50" fill="#e8590c"/>', 'width="200" height="150" viewBox="0 0 100 100"'),
  icon: box('<path stroke="none" d="M0 0h24v24H0z" fill="none"/><path d="M12 9m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0"/><path d="M12 15l3.4 5.89l1.598 -3.233l3.598 .232l-3.4 -5.889"/><path d="M6.802 12l-3.4 5.89l3.598 -.233l1.598 3.232l3.4 -5.889"/>',
    'width="200" height="150" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'),
};
