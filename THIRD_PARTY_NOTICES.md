# Third-party code and assets

Cutboard is MIT licensed. Parts of it are ports of other projects or contain their files. Releases carry this file and the others it names in `licenses/`.

## Ported, under the MIT license

- [Excalidraw](https://github.com/excalidraw/excalidraw): most of `app/`, with its translations and icons. Copyright (c) 2020 Excalidraw. Its packages `sloppy` and `laser-pointer`: Copyright (c) 2026 and 2023 Excalidraw.
- [Rough.js](https://github.com/rough-stuff/rough), path-data-parser, points-on-path, points-on-curve and hachure-fill, by way of `sloppy`, in `app/sketch`. Copyright (c) 2019 to 2023 Preet Shihn.
- [perfect-freehand](https://github.com/steveruizok/perfect-freehand), in `app/sketch`. Copyright (c) 2021 Stephen Ruiz Ltd.
- [tinycolor2](https://github.com/bgrins/TinyColor), in `app/model`. Copyright (c), Brian Grinstead, http://briangrinstead.com.
- [fuzzy](https://github.com/mattyork/fuzzy), in `app/chrome`. Copyright (c) 2012 Matt York.
- [CodeMirror](https://codemirror.net/) commands and selection mapping, in `app/widget`. Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others.
- [Tabler Icons](https://github.com/tabler/tabler-icons), by way of Excalidraw, in `app/widget/icon_data.blood`. Copyright (c) 2020-2026 Paweł Kuna.
- [Lobe Icons](https://github.com/lobehub/lobe-icons): the list of logos in `assets/catalog/lobe-logos.json`, which says where each is. Copyright (c) 2023 LobeHub. The logos themselves are trademarks of their owners. See `assets/catalog/LICENSE.txt`.
- Pele, `@excalidraw/mermaid-to-excalidraw` and Mermaid, in `app/mermaid`. See `app/mermaid/LICENSES.txt`.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Under other licenses

- `app/typeface` has ports of parts of HarfBuzz (Old MIT), Chromium and Skia (BSD) and FreeType (FreeType License), and tables from the Unicode Character Database (Unicode License V3). See `app/typeface/LICENSES.txt`.
- `assets/fonts/bundled.ttc` holds the fonts of Excalidraw and more, most of them under the SIL Open Font License. See `assets/fonts/LICENSES.txt`.
- [fractional-indexing](https://github.com/rocicorp/fractional-indexing), ported in `app/model`, is in the public domain (CC0).
- [AccessKit](https://github.com/AccessKit/accesskit-c) supplies the native accessibility adapters (MIT license). The release includes `licenses/ACCESSKIT-LICENSE.txt`.
- [SDL](https://github.com/libsdl-org/SDL) is part of every release (zlib license). See `packaging/SDL-LICENSE.txt`.
- [Blood](https://github.com/anomalyco/blood)'s standard library is compiled into the program. See `packaging/BLOOD-LICENSE.txt`.

## Only in the repository

`upstream/excalidraw` is Excalidraw's own repository as a submodule, unmodified, with its licenses.
