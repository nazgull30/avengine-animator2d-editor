# Third-party notices

This file lists the third-party components that are **distributed with the
Animator 2D studio** when its editor bundle, WebAssembly module, MCP server and
CLI are built from this tree, together with the license terms and copyright
notices their upstream projects ship.

Component names and versions are taken from the two resolution files in this
repository: `animator/editor/package-lock.json` (npm) and `animator/Cargo.lock`
(Rust). License identities and texts were taken from the installed packages and
from the license files each crate publishes in its own release. Every license
text reproduced below is unmodified except for whitespace and the placeholder
`COPYRIGHT NOTICE`, which is filled in from the per-component notices in
section 2.

This file covers third-party components only. The studio declares no license
and no copyright terms for its own code, and nothing here grants or implies any
right to it.

Section 4 covers the art in the example packs under `examples/`. That art is not
part of the editor bundle, the portable folder or any built artifact: it travels
with the example pack it belongs to, and each pack keeps its upstream terms in
its own `license.txt` beside `animator.ron`.

## 1. Components in the distribution

### 1.1 Bundled into the editor build (npm, runtime)

| Component | Version | License | Upstream |
| --- | --- | --- | --- |
| pixi.js | 8.23.0 | MIT | <https://github.com/pixijs/pixijs> |
| @xmldom/xmldom | 0.8.15 | MIT | <https://github.com/xmldom/xmldom> |
| colord | 2.14.1 | MIT | <https://github.com/omgovich/colord> |
| earcut | 3.2.4 | ISC | <https://github.com/mapbox/earcut> |
| eventemitter3 | 5.0.4 | MIT | <https://github.com/primus/eventemitter3> |
| gifuct-js | 2.1.2 | MIT | <https://github.com/matt-way/gifuct-js> |
| ismobilejs | 1.1.1 | MIT | <https://github.com/kaimallea/isMobile> |
| parse-svg-path | 0.2.0 | MIT | <https://github.com/jkroso/parse-svg-path> |
| tiny-lru | 11.4.7 | BSD-3-Clause | <https://github.com/avoidwork/tiny-lru> |
| js-binary-schema-parser | 2.0.3 | MIT | <https://github.com/matt-way/jsBinarySchemaParser> |
| react | 19.3.1 | MIT | <https://github.com/react/react> |
| react-dom | 19.3.1 | MIT | <https://github.com/react/react> |
| scheduler | 0.28.0 | MIT | <https://github.com/react/react> |
| lucide-react | 0.544.0 | ISC, with MIT portions derived from Feather | <https://github.com/lucide-icons/lucide> |
| fflate | 0.8.2 | MIT | <https://github.com/101arrowz/fflate> |
| gifenc | 1.0.3 | MIT | <https://github.com/mattdesl/gifenc> |
| mp4-muxer | 5.2.2 | MIT | <https://github.com/Vanilagy/mp4-muxer> |

`@xmldom/xmldom`, `colord`, `earcut`, `eventemitter3`, `gifuct-js`,
`ismobilejs`, `parse-svg-path` and `tiny-lru` arrive as runtime dependencies of
pixi.js; `js-binary-schema-parser` arrives as a runtime dependency of
gifuct-js; scheduler arrives as a runtime dependency of react-dom.

Type declarations carry no distributed code and are therefore not listed above:
`@webgpu/types` 0.1.74 (BSD-3-Clause), `@types/earcut` 3.0.0 (MIT),
`@types/dom-webcodecs` 0.1.19 (MIT) and `@types/wicg-file-system-access`
2020.9.8 (MIT).

### 1.2 Compiled from source into the shipped Rust artifacts

These crates are compiled into the CLI binary and the WebAssembly module that
the Node MCP server loads. Proc-macro crates among them are expanded at build
time and contribute to the artifacts only through the code the compiler emits.

| Crate | Version | License | Upstream |
| --- | --- | --- | --- |
| serde | 1.0.230 | MIT OR Apache-2.0 | <https://github.com/serde-rs/serde> |
| serde_core | 1.0.230 | MIT OR Apache-2.0 | <https://github.com/serde-rs/serde> |
| serde_derive | 1.0.230 | MIT OR Apache-2.0 | <https://github.com/serde-rs/serde> |
| serde_json | 1.0.157 | MIT OR Apache-2.0 | <https://github.com/serde-rs/json> |
| ron | 0.12.3 | MIT OR Apache-2.0 | <https://github.com/ron-rs/ron> |
| memchr | 2.8.4 | Unlicense OR MIT | <https://github.com/BurntSushi/memchr> |
| itoa | 1.0.19 | MIT OR Apache-2.0 | <https://github.com/dtolnay/itoa> |
| zmij | 1.0.23 | MIT | <https://github.com/dtolnay/zmij> |
| bitflags | 2.13.2 | MIT OR Apache-2.0 | <https://github.com/bitflags/bitflags> |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 | <https://github.com/rust-lang/cfg-if> |
| bumpalo | 3.20.4 | MIT OR Apache-2.0 | <https://github.com/fitzgen/bumpalo> |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 | <https://github.com/dtolnay/proc-macro2> |
| quote | 1.0.47 | MIT OR Apache-2.0 | <https://github.com/dtolnay/quote> |
| syn | 3.0.10 | MIT OR Apache-2.0 | <https://github.com/dtolnay/syn> |
| rustversion | 1.0.23 | MIT OR Apache-2.0 | <https://github.com/dtolnay/rustversion> |
| typeid | 1.0.3 | MIT OR Apache-2.0 | <https://github.com/dtolnay/typeid> |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 | <https://github.com/dtolnay/unicode-ident> |
| wasm-bindgen | 0.2.130 | MIT OR Apache-2.0 | <https://github.com/wasm-bindgen/wasm-bindgen> |
| wasm-bindgen-macro | 0.2.130 | MIT OR Apache-2.0 | <https://github.com/wasm-bindgen/wasm-bindgen> |
| wasm-bindgen-macro-support | 0.2.130 | MIT OR Apache-2.0 | <https://github.com/wasm-bindgen/wasm-bindgen> |
| wasm-bindgen-shared | 0.2.130 | MIT OR Apache-2.0 | <https://github.com/wasm-bindgen/wasm-bindgen> |

For every `A OR B` entry above this distribution is used under the first option
(MIT), so the MIT text in section 3 applies together with the copyright notice
listed for that crate in section 2. The Apache-2.0 text those projects
alternatively offer is at
<https://www.apache.org/licenses/LICENSE-2.0>. memchr is used under its MIT
option. unicode-ident is used under MIT together with the Unicode-3.0 text,
which is required in addition and reproduced in section 3.

### 1.3 Build and test tools (not distributed)

These are needed to build or test the distribution and are not part of the
editor bundle, the WebAssembly module, the MCP server or the CLI:

| License | Packages |
| --- | --- |
| MIT | vite 7.3.8, rollup 4.71.0 with its 26 platform binaries, esbuild 0.28.2 with its 26 platform binaries, fdir 6.5.0, fsevents 2.3.3 (macOS, optional), picomatch 4.0.7, postcss 8.5.35, tinyglobby 0.2.17, nanoid 3.3.20, csstype 3.2.4, @types/estree 1.0.11, @types/react 19.3.4, @types/react-dom 19.3.0 |
| ISC | picocolors 1.1.1 |
| BSD-3-Clause | source-map-js 1.3.0 |
| Apache-2.0 | typescript 5.9.3 |

No license text is reproduced for these packages because no part of them is
distributed with a built studio; each carries the named license at the version
pinned in `animator/editor/package-lock.json`.

These sets define what a studio built from this tree distributes: the editor
bundle contains the components in 1.1, and the Rust artifacts contain the
components in 1.2. The `dist` build output is not tracked, and the tracked
`pkg` directory holds only the five committed `wasm-bindgen` outputs described
in [the wasm guide](animator/crates/wasm/README.md), so the sets above, not a
build output, are the authoritative inventory.

## 2. Copyright notices

Each line is reproduced from the copyright statement in the component's own
license file.

### npm packages

- pixi.js — Copyright (c) 2013-2023 Mathew Groves, Chad Engler
- react, react-dom, scheduler — Copyright (c) Meta Platforms, Inc. and affiliates.
- fflate — Copyright (c) 2023 Arjun Barrett
- gifenc — Copyright (c) 2017 Matt DesLauriers
- gifuct-js, js-binary-schema-parser — Copyright (c) 2015 Matt Way
- lucide-react — Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2023 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2025. The Feather-derived portions are Copyright (c) 2013-2023 Cole Bemis.
- mp4-muxer — Copyright (c) 2023 Vanilagy
- @webgpu/types — Copyright 2022 WebGPU Developers
- @xmldom/xmldom — Copyright 2019 - present Christopher J. Brody and other contributors; Copyright 2012 - 2017 @jindw and other contributors
- colord — Copyright (c) 2020 Vlad Shilov omgovich@ya.ru
- earcut — Copyright (c) 2026, Mapbox
- eventemitter3 — Copyright (c) 2014 Arnout Kazemier
- ismobilejs — Copyright (c) 2019 Kai Mallea
- parse-svg-path — Copyright (c) 2013 Jake Rosoman
- tiny-lru — Copyright (c) 2026, Jason Mulligan

### Rust crates

- bitflags — Copyright (c) 2014 The Rust Project Developers
- bumpalo — Copyright (c) 2019 Nick Fitzgerald
- cfg-if, wasm-bindgen, wasm-bindgen-macro, wasm-bindgen-macro-support, wasm-bindgen-shared — Copyright (c) 2014 Alex Crichton
- memchr — Copyright (c) 2015 Andrew Gallant
- ron — Copyright (c) 2017 RON developers
- unicode-ident — Copyright © 1991-2023 Unicode, Inc.
- proc-macro2, quote, syn, rustversion, typeid, itoa, serde, serde_core, serde_derive, serde_json, zmij — these crates publish their MIT text with no separate copyright line; the attribution above is the crate name and version listed in section 1.2, which is the only ownership statement their releases carry.

## 3. License texts

### MIT License

Standard MIT text, reproduced for all components using it, including the
lucide-react portions derived from Feather:

```text
MIT License

COPYRIGHT NOTICE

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
```

### MIT License, text as published by proc-macro2, quote, syn, rustversion, typeid, itoa, serde, serde_core, serde_derive, serde_json and zmij

Identical terms to the MIT license above, with the line breaks their releases
use and without a copyright line:

```text
Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

### ISC License

Used by earcut and for the non-Feather portions of lucide-react:

```text
ISC License

COPYRIGHT NOTICE

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

### BSD 3-Clause License

Used by tiny-lru and @webgpu/types. Both publish the same BSD 3-Clause
conditions; they differ only in the copyright line above them and in condition
3, which tiny-lru words as "the name of tiny-lru" where @webgpu/types says "the
name of the copyright holder". The text below keeps the generic wording; read
tiny-lru's own name there when applying it to tiny-lru.

```text
COPYRIGHT NOTICE
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Unicode License V3

Required for unicode-ident in addition to MIT:

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2023 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

## 4. Example art

The example packs under `examples/` are of two kinds. Orbit, Fabric and Ribbon
are original work made in this repository: their art is generated by
`scripts/fabric-texture.mjs` and `scripts/ribbon-texture.mjs`, and no third-party
terms apply. Seven packs carry third-party art, and each ships the file below at
its pack root, exactly as it arrived.

| Pack | Art copyright | Terms | Licence file |
| --- | --- | --- | --- |
| Vine | Copyright (c) 2016, Esoteric Software LLC | Images may be redistributed only together with the licence file, and may not be used for commercial use of any kind. The project file is released into the public domain and may be used as the basis for derivative work. | [`examples/vine/license.txt`](examples/vine/license.txt) |
| Tank | Copyright (c) 2016, Esoteric Software LLC | Same terms as Vine: redistributable only with the licence file, and no commercial use of the images. | [`examples/tank/license.txt`](examples/tank/license.txt) |
| Stretchyman | Copyright (c) 2016-2025, Esoteric Software LLC | Same terms as Vine: redistributable only with the licence file, and no commercial use of the images. | [`examples/stretchyman/license.txt`](examples/stretchyman/license.txt) |
| Spineboy | Copyright (c) 2013, Esoteric Software LLC | Same terms as Vine: redistributable only with the licence file, and no commercial use of the images. | [`examples/spineboy/license.txt`](examples/spineboy/license.txt) |
| Raptor | Copyright (c) 2013, Esoteric Software LLC | Same terms as Vine: redistributable only with the licence file, and no commercial use of the images. | [`examples/raptor/license.txt`](examples/raptor/license.txt) |
| Owl | Copyright (c) 2018, Esoteric Software LLC | Same terms as Vine: redistributable only with the licence file, and no commercial use of the images. | [`examples/owl/license.txt`](examples/owl/license.txt) |
| Mix and Match | Copyright (c) 2019-2025, Esoteric Software LLC | Same terms as Vine: redistributable only with the licence file, and no commercial use of the images. | [`examples/mix-and-match/license.txt`](examples/mix-and-match/license.txt) |

What that means for this repository:

- The licence file is part of the pack. It must stay beside `animator.ron`, keep
  its exact bytes and line endings, and be copied into any folder or ZIP made
  from the pack. `.gitattributes` marks `examples/*/license.txt` as untouched by
  line-ending conversion, and the editor's portable writer copies the file
  unchanged when it saves a licensed project. Six of the seven files use CRLF
  and Mix and Match uses LF, because those are the bytes the upstream archives
  hold;
  `scripts/example-licenses.test.mjs` pins a digest of each file, so a checkout
  or a packaging step that rewrites either kind fails instead of drifting.
- The art may not be used commercially. The sample documents, clips and rig
  behaviour may be reused, because the project files are public domain.
- The studio credits the copyright holder here and in that file, and nowhere
  else. The **Examples** menu, the project importers and the launcher show the
  pack's own name with a noncommercial-art notice and never an upstream product
  or vendor as branding.

The texts are not reproduced in this file because the licence files themselves
are the notice: they are short, unmodified, and shipped with the art they cover.

## 5. Updates

When a dependency is added, removed or moved between the bundled, compiled and
build-only sets, update the matching table and, if it introduces a license text
not reproduced here, add that text. Versions in section 1 must stay equal to
`animator/editor/package-lock.json` and `animator/Cargo.lock`.
