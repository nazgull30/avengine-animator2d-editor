// Clean, headless export of the default Orbit project, for the artwork colour
// regression.
//
// The preview path renders through the shared Rust renderer from the document
// and its own uploaded textures, so it never touches the live stage or a PixiJS
// canvas. Running it here proves the demo's portable artwork reaches a clean
// export, not just the interactive stage.

import { createBundledPackAssets } from "../src/examples/bundledCharacters";
import { renderPreview } from "../src/preview";
import { createAnimatorSession } from "../src/session";

/** Rendered Orbit sheet as base64 PNG plus the asset ids it bound. */
export async function cleanOrbit() {
  const text = await (await fetch("/demo/orbit.json")).text();
  const session = await createAnimatorSession();
  try {
    session.loadJson(text);
    const images = await createBundledPackAssets(JSON.parse(text), "orbit");
    try {
      const png = await renderPreview(
        session,
        images,
        { clip: "wave", skin: "orbit" },
        {
          times_s: [0],
          cell_width: 480,
          cell_height: 480,
          columns: 1,
          bones: false,
        },
      );
      return { png, ids: images.ids() };
    } finally {
      images.dispose();
    }
  } finally {
    session.dispose();
  }
}
