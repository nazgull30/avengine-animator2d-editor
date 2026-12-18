# Avengine Animator 2D — static web bundle

Prebuilt static site. Serve this folder with any HTTP server from a nested path
such as `/releases/v0.1.0/`; no build, `npm install`, Rust toolchain or
application server is needed. The bundle uses relative URLs only, so copying
the folder under another subpath keeps working.

## Serve it

```sh
python3 -m http.server 8080
# open http://127.0.0.1:8080/
```

Behind a reverse proxy or a static host, mount the folder at a path that ends
with `/`, for example `/avengine-animator/v0.1.0/`. Keep `.nojekyll` when
publishing with GitHub Pages.

The bundle has no MCP bridge: every MCP tool needs the local launcher from the
portable ZIP. Open the bundled examples from the **Examples** menu; Vine and
Tank ship third-party art under a noncommercial licence.

## Contents

| Path | Contents |
| --- | --- |
| `index.html` | entry point with relative asset URLs |
| `assets/` | built JavaScript, CSS, images and WebAssembly |
| `help/` | in-app Help figures |
| `examples/<pack>/license.txt` | exact upstream terms of a licensed pack |
| `THIRD_PARTY_NOTICES.md` | licenses of every distributed component |
| `WEB-MANIFEST.json` | version, tag, path, size and SHA-256 of each file |

Third-party components and their licenses: `THIRD_PARTY_NOTICES.md`.
