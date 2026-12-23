import { normalizeLink } from "@excalidraw/common";
import * as embeddable from "@excalidraw/element/embeddable";
import { normalizeSVG } from "@excalidraw/element/image";
import * as elementLink from "@excalidraw/element/elementLink";
import { DOMParser } from "linkedom";

import { rng, writeFixture } from "./fixture";
import { silence } from "./arrows-scene";
import { elementMaker } from "./shape-scene";
import { groupScene } from "./transform-scene";

const r = rng(40961);
silence();

const LINKS = [
  "https://www.youtube.com/watch?v=gkGMXY0wekg", "youtu.be/gkGMXY0wekg?t=1m30s", "http://youtube.com/shorts/abc-DE_1?start=12", "https://youtu.be/abc?t=90&si=x",
  "https://www.youtube.com/playlist?list=PL123", "https://www.youtube.com/embed/videoseries?list=PL123&t=1h2m3s", "https://youtube.com/live/zzz?t=", "https://www.youtube.com/watch?app=desktop&v=x1",
  "https://www.youtube.com/embed/a_b-c?start=99999999999999999999999", "https://www.youtube.com/watch?v=a#t=33", "https://www.youtube.com/watch?v=a&t=%31%32", "https://www.youtube.com/watch?v=a&t=5m%zz",
  "https://vimeo.com/123456789", "vimeo.com/video/42?share=copy", "https://player.vimeo.com/video/42?h=1#x", "https://www.vimeo.com/channels/staff/1", "vimeo.com/ 1",
  "https://drive.google.com/file/d/1AbC-_9/view?usp=sharing", "https://drive.google.com/open?id=xyz&resourcekey=0-abc_&t=1m", "drive.google.com/uc?export=download&id=a+b", "https://www.drive.google.com/file/d/q/preview?t=75s",
  "https://drive.google.com/file/d/a%20b/view", "https://drive.google.com/drive/folders/x", "https://drive.google.com:8080/file/d/ab/view?resourcekey=!!",
  "https://www.figma.com/file/LKQ4FJ4bTnCSjedbRpk931/Sample-File?a=ü&b='(x)!*", "https://figma.com/x y\"z", "http://figma.com/a",
  "https://www.instagram.com/p/Cxyz_-1/?igsh=1", "instagram.com/some.user/reels/ABC/", "https://instagram.com/tv/q", "https://instagram.com/user/",
  "https://val.town/v/stevekrouse.whatIsValTown", "https://www.val.town/v/a_b.c$d/more", "https://www.val.town/embed/a_b.c$d?x", "https://val.town/x/a.b",
  "https://forms.microsoft.com/Pages/ResponsePage.aspx?id=1", "forms.microsoft.com/r/abc", "https://forms.microsoft.com/r/abc?embed=true",
  "https://twitter.com/excalidraw/status/1689926134580060160?s=20", "x.com/日本/status/123", "http://www.x.com/a/status/9/photo/1", "https://notx.com/a/status/9", "https://x.com/a/b/status/9",
  "https://www.reddit.com/r/excalidraw/comments/1abc/some_title/?utm=1#frag", "reddit.com/r/a/comments/b/c", "https://reddit.com/r/a/comments/b/c/d", "https://reddit.com/r/a/comments/b/",
  "https://gist.github.com/user-name/abc123", "https://gist.github.com/u/abc.js", "https://gist.github.com/u",
  "https://giphy.com/embed/xyz", "https://stackblitz.com/edit/a", "https://link.excalidraw.com/readonly/x", "https://acme.simplepdf.eu/forms/1", "https://a.b.simplepdf.eu/", "https://simplepdf.eu/", "https://www.acme.simplepdf.eu/",
  "https://example.com/a?b=c", "http://[::1]/", "not a link", "javascript:alert(1)", "https://YouTube.com/watch?v=UP", "HTTPS://WWW.VIMEO.COM/1", "https://youtube.com.evil.com/watch?v=1", "https://evil.com/youtube.com", "", "https://", "x", "//youtube.com/watch?v=1", "/x?element=1",
];
const HTML = [
  `<iframe width="560" height="315" src="https://www.youtube.com/embed/gkGMXY0wekg" title="YouTube" allowfullscreen></iframe>`, `<iframe SRC='https://a.b/c' >`, `<IFRAME\nsrc="x">`, `<iframe src="x"> `, `<iframe data-src="q" src="x">y</iframe>`,
  `<blockquote class="twitter-tweet"><p lang="en">Hi</p>&mdash; <a href="https://twitter.com/a/status/1?ref_src=x">Aug</a></blockquote> <script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>`,
  `<blockquote class="reddit-embed-bq" style="height:316px"><a href="https://www.reddit.com/r/a/comments/b/c/">x</a></blockquote>`, `<blockquote cite="z" data-x\u00a0href='https://x.com/q'>`, `<BLOCKQUOTE x HREF="http://twitter.com/">`,
  `<script src="https://gist.github.com/user/abc.js"></script>`, `<script async\nsrc='https://gist.github.com/user/a.js.js'></script>`, `<script src="https://gist.github.com/us\ner/abc.js"></script>`,
  `https://giphy.com/gifs/dog-funny-abc123`, `https://media.giphy.com/clips/abc123?x`, `giphyXcom/embed/a-b-c-`, `https://giphy.com/gifs/`, `<div><iframe src="x"></iframe></div>`, `<blockquote href="">`, "plain", "", `<iframe src=x>`,
];

const mutate = (s: string) => {
  const at = r.int(0, s.length);
  const other = r.pick([...LINKS, ...HTML]);
  return r.pick([
    () => s.slice(0, at) + s.slice(at + r.int(1, 3)),
    () => s.slice(0, at) + r.pick(["/", "?", "&", "=", "#", ".", " ", "-", "a", "1", "t=5", "www.", "%", "\n", "é", "\"", "'", ">", "\u00a0", ":"]) + s.slice(at),
    () => s.slice(0, at) + other.slice(r.int(0, other.length)),
    () => s.toUpperCase(), () => s.replace("https://", ""), () => s.replace("https://", "http://www."), () => `${s}&start=${r.int(0, 200)}`, () => `${s}?t=${r.int(0, 3)}h${r.int(0, 70)}m`,
  ])();
};
const links = [...LINKS, ...HTML];
for (let k = 0; k < 900; k++) links.push(mutate(r.pick(k % 3 ? LINKS : links)));

const embeds = [...new Set(links)].map((link) => {
  const once = embeddable.getEmbedLink(link) as any;
  const again = embeddable.getEmbedLink(link) as any;
  return [
    link, embeddable.maybeParseEmbedSrc(link), embeddable.embeddableURLValidator(link, undefined),
    once && [once.type, once.link ?? "", once.srcdoc ? [once.srcdoc("light"), once.srcdoc("dark")] : null, once.intrinsicSize.w, once.intrinsicSize.h, once.sandbox.allowSameOrigin, !!once.error, !!again.error],
  ];
});

const LOCATIONS = ["https://excalidraw.com/", "https://excalidraw.com/?a=1&element=old&b=x y&element=older#json=1,2", "http://localhost:3000/draw?x=é+%41&&=3&y", "not a url", "https://excalidraw.com:443/#q?z"];
const elementLinks = [];
for (const location of LOCATIONS) {
  (globalThis as any).window = { location: { href: location, host: URL.canParse(location) ? new URL(location).host : "" } };
  for (const id of ["abc_-XYZ", "a b&c=d+é", "", "*~'()"]) elementLinks.push(["make", location, id, elementLink.defaultGetElementLinkFromSelection(id, "element")]);
  if (!URL.canParse(location)) continue;
  for (const url of ["https://excalidraw.com/?element=x", "https://excalidraw.com/#element=x", "https://excalidraw.com/?a&element", "http://localhost:3000/?q=1&element=a%20b+c", "http://localhost/?element=1", "/?element=1", "https://EXCALIDRAW.com:443/a?elEment=1&element=%ff"]) {
    elementLinks.push(["read", location, url, elementLink.isElementLink(url), elementLink.parseElementLinkFromURL(url)]);
  }
}
const make = elementMaker(r, 100);
const targets = [];
for (let n = 0; n < 60; n++) {
  const all = r.next() < 0.5 ? groupScene(r, { frames: [0, 0], count: [2, 5] }) : [0, 1, 2].map(() => make("rectangle", { groupIds: r.pick([["g1"], ["g0", "g1"], ["g2"]]) }));
  const picked = all.filter(() => r.next() < 0.5);
  const groups = r.pick([[], ["g1"], ["g3", "g1"]]);
  targets.push([all.map((e) => [e.id, e.groupIds]), picked.map((e) => all.indexOf(e)), groups, elementLink.getLinkIdAndTypeFromSelection(picked, { selectedGroupIds: Object.fromEntries(groups.map((g) => [g, true])) })]);
}

// Bun has no DOM; the parts of this one that `normalizeSVG` touches behave as a browser's.
class SvgParser { parseFromString(text: string) { return new DOMParser().parseFromString(text, "image/svg+xml") as any; } }
Object.assign(globalThis, { DOMParser: SvgParser });
const svgs = [];
for (const width of ["", ` width="100%"`, ` width="auto"`, ` width="40"`, ` width="3em"`, ` width=""`]) {
  for (const height of ["", ` height="50%"`, ` height="30"`]) {
    for (const box of ["", ` viewBox="0 0 120.5 80"`, ` viewBox="-5 -5 10 20"`, ` viewBox="0,0,10,20"`, ` viewBox=""`, ` viewBox="1  2 3.5.6 7 8 9"`]) {
      const space = r.next() < 0.3 ? "" : ` xmlns="http://www.w3.org/2000/svg"`;
      const [open, close] = r.pick([["", ""], ["", ""], ["<!-- <svg width=\"1\"> -->", ""], ["<?xml version=\"1.0\"?>", ""]]);
      const parts = r.next() < 0.5 ? [space, width, height, box] : [box, height, width, space];
      const text = `${open}<svg${parts.join("")}><g id="a"></g></svg>${close}`;
      const svg = new SvgParser().parseFromString(normalizeSVG(text), ).querySelector("svg");
      svgs.push([text, ["xmlns", "width", "height", "viewBox"].map((name) => svg.getAttribute(name))]);
    }
  }
}
writeFixture("shape", "transform-links", { embeds, elementLinks, targets, svgs, normalized: normalizeLink("a") });
