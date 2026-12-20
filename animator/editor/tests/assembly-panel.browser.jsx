// Layered-assembly controls in the browser: one real session, one page and the
// assembly panel itself, so every assertion runs against the shared document
// store exactly as the editor does.
//
// The document starts as the textured rig fixture with a third slot added, so
// the same screen carries two whole-image attachments, a free slot to place a
// separate PNG into, a clip with a keyed rotation that a pivot edit must leave
// byte-identical, and four slots to restack.

import React from "react";
import { createRoot } from "react-dom/client";
import "../src/style.css";
import { ImageAssets } from "../src/imageAssets";
import { AssemblyPanel } from "../src/assembly/AssemblyPanel";
import { createAnimatorSession } from "../src/session";
import rig from "./fixtures/textured/rig.json";

const base = structuredClone(rig);
base.slots.push({
  id: "hand_slot",
  name: "Hand Slot",
  bone: "forearm",
  layer: "base",
  default_attachment: null,
  draw_order: 2,
});
base.skins[0].slots.push({
  slot: "hand_slot",
  attachments: [
    {
      id: "hand_image",
      name: "Hand Image",
      pivot: { offset: { x: 0, y: 0 }, rotation_rad: 0 },
      kind: {
        kind: "image",
        asset: "hand",
        region: null,
        size: { x: 0.6, y: 0.5 },
      },
    },
  ],
});
base.skins[0].slots
  .find((group) => group.slot === "body_slot")
  .attachments.push({
    id: "body_cell",
    name: "Body Cell",
    pivot: { offset: { x: 0.7, y: -0.25 }, rotation_rad: 0 },
    kind: {
      kind: "image",
      asset: "body",
      region: [0, 0, 24, 20],
      size: { x: 0.6, y: 0.5 },
    },
  });
base.textures = { ...base.textures, hand: "parts/hand.png" };

let images = new ImageAssets();
let root;
let session;
let history = { undo: 0, redo: 0 };
let host;

async function png(width, height, paint) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext("2d"), width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return new File([blob], "part.png", { type: "image/png" });
}

window.fixture = {
  commands: [],
  drafts: [],
  get images() {
    return images;
  },
  /** Load the fixture document and three decodable PNGs, then mount. */
  async load() {
    session = await createAnimatorSession();
    session.loadJson(JSON.stringify(base));
    await images.load(
      "body",
      await png(80, 40, (context) => {
        context.fillStyle = "rgb(210,120,60)";
        context.fillRect(4, 4, 72, 32);
      }),
    );
    await images.load(
      "head",
      await png(24, 20, (context) => {
        context.fillStyle = "rgb(60,90,240)";
        context.fillRect(0, 0, 24, 20);
      }),
    );
    await images.load(
      "hand",
      await png(40, 32, (context) => {
        context.fillStyle = "rgb(80,200,120)";
        context.fillRect(8, 6, 24, 20);
      }),
    );
    history = { undo: 0, redo: 0 };
    this.commands.length = 0;
    this.drafts.length = 0;
    this.mount();
  },
  /** Load a project with no slots so the panel has to explain the empty state. */
  async loadEmpty() {
    this.unmount();
    session = await createAnimatorSession();
    session.loadJson(
      JSON.stringify({
        ...base,
        slots: [],
        skins: [{ id: "default", name: "Default", slots: [] }],
        default_skin: "default",
        masks: [],
        clips: [],
        poses: [],
        constraints: [],
      }),
    );
    history = { undo: 0, redo: 0 };
    this.commands.length = 0;
    this.drafts.length = 0;
    this.mount();
  },
  /** One apply that reports the store's own refusal, like the editor does. */
  apply(command) {
    this.commands.push(command);
    try {
      session.apply(session.revision, command);
    } catch (failure) {
      return {
        ok: false,
        message: failure instanceof Error ? failure.message : String(failure),
      };
    }
    history.undo += 1;
    history.redo = 0;
    this.mount();
    return { ok: true };
  },
  undo() {
    session.undo(session.revision);
    history.undo = Math.max(0, history.undo - 1);
    history.redo += 1;
    this.mount();
  },
  redo() {
    session.redo(session.revision);
    history.redo = Math.max(0, history.redo - 1);
    history.undo += 1;
    this.mount();
  },
  /** Publish the project exactly as the editor does: a fresh snapshot. */
  mount() {
    const snapshot = session.snapshot();
    host ??= document.body.appendChild(document.createElement("div"));
    root ??= createRoot(host);
    root.render(
      <AssemblyPanel
        doc={snapshot.document}
        revision={snapshot.revision}
        skin="default"
        images={images}
        imageIds={["body", "head", "hand"]}
        clip={null}
        time_s={0}
        snapshot={snapshot}
        pause={() => {}}
        onPreview={(ron) => window.fixture.pushDraft(ron)}
        apply={(command) => window.fixture.apply(command)}
      />,
    );
  },
  pushDraft(ron) {
    if (!ron) return;
    this.drafts.push(ron);
  },
  get draft() {
    return this.drafts.at(-1) ?? null;
  },
  revision() {
    return session.revision;
  },
  documentJson() {
    return session.exportJson().document;
  },
  commandsOf(type) {
    return this.commands.filter((command) => command.type === type);
  },
  attachments() {
    const document = session.snapshot().document;
    return document.skins
      .find((skin) => skin.id === "default")
      .slots.flatMap((group) =>
        group.attachments.map((attachment) => ({
          slot: group.slot,
          id: attachment.id,
          name: attachment.name,
          kind: attachment.kind.kind,
          asset: attachment.kind.asset ?? null,
          region: attachment.kind.region ?? null,
          size: attachment.kind.size ?? null,
          pivot: attachment.pivot,
        })),
      );
  },
  slots() {
    return session
      .snapshot()
      .document.slots.map((slot) => ({
        id: slot.id,
        name: slot.name,
        order: slot.draw_order,
      }));
  },
  /** Clip tracks and attachment bytes a pivot edit must leave untouched. */
  poseBytes() {
    const document = session.snapshot().document;
    return JSON.stringify({
      clips: document.clips,
      annotations: document.annotations ?? [],
    });
  },
  setLanguage(language) {
    localStorage.setItem("avengine.animator.help.language", language);
    document.documentElement.dataset.helpLanguage = language;
    globalThis.dispatchEvent(
      new CustomEvent("animator-help-language", { detail: language }),
    );
  },
  unmount() {
    root?.unmount();
    session?.dispose();
    session = undefined;
    root = undefined;
    images.dispose();
    images = new ImageAssets();
  },
};
