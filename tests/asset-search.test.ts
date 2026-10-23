import { expect, spyOn, test } from "bun:test";
import { assetSearchSchema, cancelAssetSearch, searchAssets } from "../engine/asset-search";
import * as assets from "../engine/assets";

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><path d="M10 10h60v20H10z"/></svg>');

test("cancellation at research completion rejects before starting candidate previews", async () => {
  for (const empty of [false, true]) {
    const jobId = `cancel-completed-research-${empty}`;
    let downloads = 0;
    const pending = searchAssets(assetSearchSchema.parse({ query: "Fixture", research: true, jobId }), {
      research: async () => {
        expect(cancelAssetSearch(jobId).cancelled).toBe(true);
        return empty ? [] : [{
          title: "Fixture", entity: "Fixture", assetUrl: "https://fixture.example/logo.svg",
          sourcePageUrl: "https://fixture.example/brand", sourceKind: "official",
          rationale: "The fixture identifies this mark.",
        }];
      },
      download: async url => { downloads++; return { bytes: svg, contentType: "image/svg+xml", url }; },
    });
    await expect(pending).rejects.toThrow("Asset search cancelled.");
    expect(downloads).toBe(0);
    expect(cancelAssetSearch(jobId).cancelled).toBe(false);
  }
});

test("a disconnected search retains its cancellation reason when a preview download has finished", async () => {
  for (const bytes of [svg, Buffer.from("not an image")]) {
    const controller = new AbortController(), jobId = "cancel-completed-preview";
    const pending = searchAssets(assetSearchSchema.parse({ query: "OpenAI", jobId }), {
      download: async url => {
        controller.abort(new Error("Preview client disconnected."));
        return { bytes, contentType: "image/svg+xml", url };
      },
    }, controller.signal);
    await expect(pending).rejects.toThrow("Preview client disconnected.");
    expect(cancelAssetSearch(jobId).cancelled).toBe(false);
  }
});

test("cancellation during preview decoding cannot publish a successful search", async () => {
  const jobId = "cancel-decoded-preview", normalize = assets.normalizeAsset;
  const decoder = spyOn(assets, "normalizeAsset").mockImplementation(async (...args) => {
    const image = await normalize(...args);
    cancelAssetSearch(jobId);
    return image;
  });
  try {
    await expect(searchAssets(assetSearchSchema.parse({ query: "OpenAI", jobId }), {
      download: async url => ({ bytes: svg, contentType: "image/svg+xml", url }),
    })).rejects.toThrow("Asset search cancelled.");
    expect(cancelAssetSearch(jobId).cancelled).toBe(false);
  } finally { decoder.mockRestore(); }
});
