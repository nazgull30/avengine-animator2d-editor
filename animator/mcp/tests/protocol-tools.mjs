//! Advertised tool surface for the Node stdio server.
//!
//! `tools.json` is the single copy of the twenty-four `tools/list` definitions:
//! the nine legacy standalone tools, the two additive target tools, the
//! checkpoint, IK reach, motion variant, standalone native preview and motion
//! library tools, the storyboard planner, the comparison planner and the
//! filesystem project tool, then the bridge-only entries last (the previous
//! transport tools and the additive live-view tool). These checks keep
//! it structurally valid, keep the shared `$defs` reference block resolvable and
//! bounded, and — when `AVENGINE_ANIMATOR_MCP_BIN` points at a server binary —
//! keep the legacy tool names byte-for-byte identical to what the previous
//! server advertised. The binary comparison is parity evidence only: no runtime
//! code imports or spawns it, and the additive names are filtered out before
//! comparing.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createSession, ADDITIVE_BRIDGE_TOOL_NAMES, BRIDGE_ONLY_TOOL_NAMES, LEGACY_TOOL_NAMES, CHECKPOINT_TOOL_NAMES, MOTION_TOOL_NAMES, REACH_TOOL_NAMES, STANDALONE_ONLY_TOOL_NAMES, STANDALONE_TOOL_NAMES, STORYBOARD_TOOL_NAMES, COMPARISON_TOOL_NAMES, PROJECT_TOOL_NAMES, TARGET_TOOL_NAMES, VARIANT_TOOL_NAMES } from '../protocol.mjs';
import { previewTimesIfValid, validPreviewSuccessText } from '../bridge-validators.mjs';

const tools = JSON.parse(readFileSync(new URL('../tools.json', import.meta.url), 'utf8'));

/** The editor's own live-view schema, the source `animator_view` advertises. */
const viewSchema = JSON.parse(
  readFileSync(new URL('../../editor/src/bridge/view.schema.json', import.meta.url), 'utf8'),
);

/** Names live in both modes with one compatible schema. */
const SHARED_TOOL_NAMES = ['animator_assets'];

/** The tool list without any additive name, i.e. the previous surface. */
const legacyTools = tools.filter(
  (tool) =>
    !TARGET_TOOL_NAMES.includes(tool.name) &&
    !CHECKPOINT_TOOL_NAMES.includes(tool.name) &&
    !REACH_TOOL_NAMES.includes(tool.name) &&
    !VARIANT_TOOL_NAMES.includes(tool.name) &&
    !STANDALONE_ONLY_TOOL_NAMES.includes(tool.name) &&
    !MOTION_TOOL_NAMES.includes(tool.name) &&
    !STORYBOARD_TOOL_NAMES.includes(tool.name) &&
    !COMPARISON_TOOL_NAMES.includes(tool.name) &&
    !SHARED_TOOL_NAMES.includes(tool.name) &&
    !PROJECT_TOOL_NAMES.includes(tool.name) &&
    !ADDITIVE_BRIDGE_TOOL_NAMES.includes(tool.name),
);
const KEYS = { text: ['text', 'string'], image: ['data', 'string'] };
const FIXTURE = join(fileURLToPath(new URL('.', import.meta.url)), 'protocol-fixture.mjs');

/** Resolve one local $defs reference so shared shapes stay checkable. */
function resolveRef(defs, schema) {
  if (typeof schema?.$ref !== 'string') return schema;
  return defs[schema.$ref.slice('#/$defs/'.length)];
}

function bridgeSecret() {
  return 'nodestdio-parity-secret-0123456789';
}

function askBinary(args, env) {
  const bin = process.env.AVENGINE_ANIMATOR_MCP_BIN;
  const requests = args.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n';
  const result = spawnSync(bin, [], { input: requests, encoding: 'utf8', env, timeout: 60_000 });
  assert.equal(result.status, 0, `binary exited non-zero: ${result.stderr}`);
  return parseLines(result.stdout);
}

function parseLines(text) {
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

/** Run the same request script through the Node server with a stub owner. */
function askNode(lines, env = {}) {
  const result = spawnSync(process.execPath, [FIXTURE, 'default'], {
    input: lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, AVENGINE_ANIMATOR_MCP_BRIDGE: '', ...env },
  });
  assert.equal(result.status, 0, `node server exited non-zero: ${result.stderr}`);
  assert.equal(result.stderr, '');
  return parseLines(result.stdout);
}

function binaryOrSkip(t) {
  const bin = process.env.AVENGINE_ANIMATOR_MCP_BIN;
  if (!bin) {
    t.skip('AVENGINE_ANIMATOR_MCP_BIN is not set');
    return null;
  }
  return bin;
}

function initializeRequest(id) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nodestdio', version: '1' } },
  };
}

test('declares the advertised tools in stable mode order: nine legacy, two additive, one checkpoint, one reach, one variant, two standalone-only, one parametric motion, one storyboard, one comparison, one project, one shared asset and five bridge-only last', () => {
  assert.ok(Array.isArray(tools), 'tools.json must be a JSON array');
  assert.equal(tools.length, 26);
  const names = tools.map((tool) => tool.name);
  assert.deepEqual(names, [
    ...STANDALONE_TOOL_NAMES,
    ...TARGET_TOOL_NAMES,
    ...CHECKPOINT_TOOL_NAMES,
    ...REACH_TOOL_NAMES,
    ...VARIANT_TOOL_NAMES,
    ...STANDALONE_ONLY_TOOL_NAMES,
    ...MOTION_TOOL_NAMES,
    ...STORYBOARD_TOOL_NAMES,
    ...COMPARISON_TOOL_NAMES,
    ...PROJECT_TOOL_NAMES,
    ...BRIDGE_ONLY_TOOL_NAMES.slice(0, 3),
    ...SHARED_TOOL_NAMES,
    ...BRIDGE_ONLY_TOOL_NAMES.slice(3),
  ]);
  assert.deepEqual(legacyTools.map((tool) => tool.name), [...LEGACY_TOOL_NAMES]);
  assert.deepEqual(ADDITIVE_BRIDGE_TOOL_NAMES, [
    'animator_view',
    'animator_library',
    'animator_screenshot',
  ]);
  assert.equal(new Set(names).size, names.length, 'tool names must be unique');
  for (const name of names) {
    assert.match(name, /^[a-z][a-z0-9_]{0,63}$/);
  }
});

test('every tool has a description and a closed object input schema', () => {
  for (const tool of tools) {
    assert.deepEqual(Object.keys(tool), ['name', 'description', 'inputSchema'], tool.name);
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 20, `${tool.name} description is too thin`);
    assert.equal(tool.inputSchema.type, 'object', tool.name);
    if (Array.isArray(tool.inputSchema.oneOf)) {
      assert.ok(tool.inputSchema.oneOf.length > 0, tool.name);
    } else {
      assert.equal(typeof tool.inputSchema.properties, 'object', tool.name);
      assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    }
  }
});

test('animator_export_video advertises one closed begin shape per clip set', () => {
  const tool = tools.find((entry) => entry.name === 'animator_export_video');
  const branches = tool.inputSchema.oneOf;
  assert.deepEqual(
    branches.map((branch) => branch.properties.action.const),
    ['begin', 'status', 'chunk', 'end'],
  );
  for (const branch of branches) {
    assert.equal(branch.additionalProperties, false, JSON.stringify(branch.properties.action));
  }
  const options = branches[0].properties.options;
  assert.equal(options.additionalProperties, false);
  assert.deepEqual(options.anyOf, [{ required: ['clip'] }, { required: ['clips'] }]);
  assert.deepEqual(Object.keys(options.properties), [
    'background',
    'clip',
    'clips',
    'format',
    'maxBytes',
    'preset',
    'repeats',
    'skin',
  ]);
  const clips = options.properties.clips;
  assert.equal(clips.type, 'array');
  assert.equal(clips.minItems, 1);
  assert.equal(clips.maxItems, 8);
  assert.equal(clips.uniqueItems, true);
  assert.equal(clips.items.type, 'string');
  assert.equal(clips.items.minLength, 1);
  assert.equal(clips.items.maxLength, 256);
  // A batch reuses the single-clip settings, so `clip` is never required twice.
  assert.deepEqual(options.required, ['skin', 'format', 'preset', 'background', 'repeats']);
});

test('every $ref resolves inside the same tool input schema', () => {
  const visit = (value, defs, toolName, refs) => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, defs, toolName, refs);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    if (typeof value.$ref === 'string') {
      assert.ok(value.$ref.startsWith('#/$defs/'), `${toolName} has a non-local $ref`);
      const key = value.$ref.slice('#/$defs/'.length);
      assert.ok(Object.hasOwn(defs, key), `${toolName} references missing $defs.${key}`);
      refs.push(key);
    }
    for (const [key, entry] of Object.entries(value)) {
      if (key === '$ref') continue;
      visit(entry, defs, toolName, refs);
    }
  };

  let total = 0;
  for (const tool of tools) {
    const defs = tool.inputSchema.$defs ?? {};
    const refs = [];
    visit(tool.inputSchema, defs, tool.name, refs);
    assert.ok(!Object.hasOwn(tool.inputSchema, '$ref'), `${tool.name} inputSchema cannot be a bare $ref`);
    if (Object.keys(defs).length > 0) {
      for (const key of Object.keys(defs)) {
        assert.ok(refs.includes(key), `${tool.name} defines unused $defs.${key}`);
      }
    }
    total += refs.length;
  }
  assert.ok(total > 0, 'at least one tool must share a $defs definition');
});

test('animator_apply advertises the document command and constraint shapes', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  assert.deepEqual(Object.keys(defs), [
    'locked_key',
    'locked_time_range',
    'locked_track',
    'alpha',
    'bone_influences',
    'ch',
    'coef',
    'command',
    'corrective_shape',
    'interp',
    'kinds',
    'locks',
    'objectRef',
    'offset',
    'optional_locks',
    'parameter_channel',
    'path',
    'path_point_offset',
    'path_segment',
    'transform2d',
    'u16',
    'unit',
    'vec2',
    'vertex_locks',
    'vertices',
    'noise_channel',
    'support_point',
    'motion_variants_request',
    'proposed_key_edit',
    'proposed_edit_selection',
    'weighted_influence',
    'weighted_point',
    'weighted_path_segment',
    'weighted_path',
  ]);
  assert.deepEqual(apply.inputSchema.$defs.noise_channel.required, [
    'node',
    'translation_units',
    'rotation_rad',
  ]);
  assert.deepEqual(apply.inputSchema.$defs.motion_variants_request.required, [
    'clip',
    'skin',
    'seed',
    'count',
    'key_interval_s',
    'channels',
    'support',
    'sample_count',
  ]);
  const proceduralBake = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'bake_procedural_motion',
  );
  assert.deepEqual(proceduralBake.required, ['type', 'clip', 'start_s', 'end_s']);
  const variantBake = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'bake_motion_variant',
  );
  assert.deepEqual(variantBake.required, [
    'type',
    'request',
    'variant',
    'start_s',
    'end_s',
    'fps',
  ]);
  assert.deepEqual(variantBake.properties.fps, {
    maximum: 120,
    minimum: 1,
    type: 'integer',
  });
  const variantsTool = tools.find((tool) => tool.name === 'animator_variants');
  assert.ok(variantsTool !== undefined, 'tools.json is missing animator_variants');
  assert.deepEqual(variantsTool.inputSchema.required, ['request']);
  assert.deepEqual(variantsTool.inputSchema.properties.request, {
    $ref: '#/$defs/motion_variants_request',
  });
  assert.deepEqual(apply.inputSchema.properties.command, { $ref: '#/$defs/command' });
  assert.deepEqual(apply.inputSchema.properties.commands.items, { $ref: '#/$defs/command' });
  // The preview switch is the only argument that changes nothing when present:
  // it returns a bounded diff of the same payload instead of committing it.
  assert.equal(apply.inputSchema.properties.preview.type, 'boolean');
  // The variant comparison adds two closed arguments: exactly two proposed
  // batches and one bounded sample request over the same original animation.
  assert.deepEqual(apply.inputSchema.properties.variants, {
    items: { items: { $ref: '#/$defs/command' }, type: 'array' },
    maxItems: 2,
    minItems: 2,
    type: 'array',
  });
  assert.deepEqual(apply.inputSchema.properties.sample, {
    additionalProperties: false,
    properties: {
      clip: { type: ['string', 'null'] },
      nodes: { items: { type: 'string' }, maxItems: 32, type: 'array' },
      pose: { type: ['string', 'null'] },
      skin: { type: 'string' },
      times_s: { items: { type: 'number' }, maxItems: 16, type: 'array' },
    },
    required: ['skin', 'times_s'],
    type: 'object',
  });
  assert.deepEqual(apply.inputSchema.required, ['base_revision']);
  assert.deepEqual(apply.inputSchema.anyOf, [
    { required: ['command'] },
    { required: ['commands'] },
    { required: ['variants'] },
  ]);

  const tags = defs.command.oneOf.map((variant) => variant.properties.type.const);
  assert.deepEqual(tags, [
    'replace_document',
    'set_keyframe',
    'move_keyframe',
    'remove_keyframe',
    'set_node_inheritance',
    'set_node_parent',
    'add_constraint',
    'update_constraint',
    'move_constraint',
    'delete_constraint',
    'set_symmetric_pair',
    'remove_symmetric_pair',
    'set_slot_range_mask',
    'remove_slot_range_mask',
    'set_mask_key',
    'remove_mask_key',
    'set_contact_point',
    'remove_contact_point',
    'set_influence_key',
    'remove_influence_key',
    'set_path_key',
    'remove_path_key',
    'set_path_deform_key',
    'remove_path_deform_key',
    'bake_modifiers',
    'bake_procedural_motion',
    'bake_motion_variant',
    'convert_image_attachment_to_mesh',
    'set_mesh_vertex_weights',
    'assign_automatic_mesh_weights',
    'normalize_mesh_weights',
    'smooth_mesh_weights',
    'prune_mesh_weights',
    'set_mesh_weight_locks',
    'create_linked_mesh_attachment',
    'detach_linked_mesh_attachment',
    'set_mesh_deform_key',
    'move_mesh_deform_key',
    'remove_mesh_deform_key',
    'move_mesh_vertex',
    'insert_mesh_vertex',
    'remove_mesh_vertex',
    'flip_mesh_diagonal',
    'set_mesh_corrective_shape',
    'remove_mesh_corrective_shape',
    'switch_two_bone_ik_to_fk',
    'switch_two_bone_fk_to_ik',
    'filter_clip_motion',
    'simplify_clip_motion',
    'repair_clip_loop_seam',
    'correct_contact_drift',
    'set_locked_bones',
    'set_locked_tracks',
    'set_locked_keys',
    'set_locked_time_ranges',
    'apply_proposed_edits',
    'batch',
  ]);
  for (const variant of defs.command.oneOf) {
    assert.equal(variant.type, 'object', 'command variants must be objects');
    assert.equal(variant.additionalProperties, false, 'command variants must be closed');
    assert.ok(variant.required.includes('type'), 'every command variant requires type');
  }
  const motionFilter = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'filter_clip_motion',
  );
  assert.deepEqual(motionFilter.required, ['type', 'clip']);
  assert.deepEqual(motionFilter.properties.strength, { $ref: '#/$defs/unit' });
  assert.deepEqual(motionFilter.properties.anchor_times, {
    items: { type: 'number' },
    type: 'array',
  });
  const motionSimplify = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'simplify_clip_motion',
  );
  assert.deepEqual(motionSimplify.required, ['type', 'clip']);
  assert.deepEqual(motionSimplify.properties.samples_per_span, {
    maximum: 256,
    minimum: 1,
    type: 'integer',
  });
  const loopSeam = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'repair_clip_loop_seam',
  );
  assert.deepEqual(loopSeam.required, ['type', 'clip']);
  assert.deepEqual(Object.keys(loopSeam.properties).sort(), ['clip', 'type']);
  const contactDrift = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'correct_contact_drift',
  );
  assert.deepEqual(contactDrift.required, ['type', 'clip', 'skin', 'start_s', 'end_s']);
  assert.deepEqual(Object.keys(contactDrift.properties).sort(), [
    'clip',
    'end_s',
    'node',
    'point',
    'pose',
    'skin',
    'start_s',
    'target',
    'type',
  ]);
  assert.equal(contactDrift.additionalProperties, false);
  assert.deepEqual(contactDrift.properties.point, { type: 'string' });
  assert.deepEqual(contactDrift.properties.node, { type: 'string' });
  assert.deepEqual(contactDrift.properties.target, { type: ['string', 'null'] });
  for (const tag of ['filter_clip_motion', 'simplify_clip_motion', 'repair_clip_loop_seam', 'correct_contact_drift']) {
    assert.match(apply.description, new RegExp(tag));
  }

  // Independent rotation and scale inheritance are one discoverable, closed
  // command: both booleans are required so a solve never sees a half-written
  // pair, and the patch tool exposes the same two fields on nodes.
  const inheritance = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'set_node_inheritance',
  );
  assert.deepEqual(inheritance.required, [
    'type',
    'node',
    'inherit_rotation',
    'inherit_scale',
  ]);
  assert.deepEqual(Object.keys(inheritance.properties).sort(), [
    'inherit_rotation',
    'inherit_scale',
    'node',
    'type',
  ]);
  assert.deepEqual(inheritance.properties.inherit_rotation, { type: 'boolean' });
  assert.deepEqual(inheritance.properties.inherit_scale, { type: 'boolean' });
  const patchDefs = tools.find((tool) => tool.name === 'animator_patch').inputSchema.$defs;
  for (const name of ['nodeCreate', 'nodeFields']) {
    assert.deepEqual(patchDefs[name].properties.inherit_rotation, { type: 'boolean' }, name);
    assert.deepEqual(patchDefs[name].properties.inherit_scale, { type: 'boolean' }, name);
  }

  // Reparenting is a closed command: both fields are required so a client
  // cannot omit the new parent and silently mean "keep the current one".
  const reparent = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'set_node_parent',
  );
  assert.ok(reparent !== undefined, 'tools.json is missing set_node_parent');
  assert.deepEqual(reparent.required, ['type', 'node', 'parent']);
  assert.deepEqual(Object.keys(reparent.properties).sort(), ['node', 'parent', 'type']);
  assert.deepEqual(reparent.properties.parent, { type: ['string', 'null'] });
  assert.equal(reparent.additionalProperties, false);
  assert.ok(reparent.description.length > 20);

  // The alpha command is discoverable: its description names the explicit
  // coverage and the alpha shape proves it is required, not a bound file.
  const convert = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'convert_image_attachment_to_mesh',
  );
  assert.deepEqual(convert.required, ['type', 'slot', 'attachment', 'alpha']);
  assert.deepEqual(convert.properties.alpha, { $ref: '#/$defs/alpha' });
  assert.deepEqual(defs.alpha.required, ['width', 'height', 'coverage']);
  assert.match(defs.alpha.description, /row-major alpha coverage/i);
  assert.deepEqual(defs.alpha.properties.threshold, {
    maximum: 1,
    minimum: 0,
    type: 'number',
  });
  assert.equal(defs.alpha.additionalProperties, false);
  assert.match(apply.description, /convert_image_attachment_to_mesh/);
  assert.match(apply.description, /alpha coverage/);

  // The two linked mesh commands are discoverable too: the description names
  // both tags, and creation advertises the link's own texture and the optional
  // pivot/region it may replace.
  const create = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'create_linked_mesh_attachment',
  );
  assert.ok(create !== undefined, 'tools.json is missing create_linked_mesh_attachment');
  assert.deepEqual(create.required, ['type', 'source', 'skin', 'id', 'asset']);
  assert.deepEqual(Object.keys(create.properties).sort(), [
    'asset',
    'id',
    'name',
    'pivot',
    'region',
    'skin',
    'source',
    'type',
  ]);
  assert.equal(create.additionalProperties, false);
  const pivot = create.properties.pivot;
  assert.deepEqual(pivot.required, ['offset', 'rotation_rad']);
  assert.deepEqual(pivot.properties.offset, { $ref: '#/$defs/vec2' });
  assert.equal(pivot.additionalProperties, false);
  // The optional source-pixel region is a bounded u16 rectangle.
  assert.deepEqual(create.properties.region, {
    items: { $ref: '#/$defs/u16' },
    maxItems: 4,
    minItems: 4,
    type: 'array',
  });
  assert.deepEqual(resolveRef(defs, create.properties.region.items), {
    maximum: 65535,
    minimum: 0,
    type: 'integer',
  });
  const detach = defs.command.oneOf.find(
    (variant) => variant.properties.type.const === 'detach_linked_mesh_attachment',
  );
  assert.ok(detach !== undefined, 'tools.json is missing detach_linked_mesh_attachment');
  assert.deepEqual(detach.required, ['type', 'slot', 'attachment']);
  assert.deepEqual(Object.keys(detach.properties).sort(), ['attachment', 'slot', 'type']);
  assert.equal(detach.additionalProperties, false);
  assert.match(apply.description, /create_linked_mesh_attachment/);
  assert.match(apply.description, /detach_linked_mesh_attachment/);
  for (const variant of [create, detach]) {
    assert.equal(typeof variant.description, 'string');
    assert.ok(variant.description.length > 20, 'linked mesh variants must stay discoverable');
  }

  const assets = tools.find((tool) => tool.name === 'animator_assets');
  assert.ok(assets.inputSchema.properties.action.enum.includes('convert'));
  assert.ok(assets.inputSchema.oneOf.some((branch) => branch.properties.action.const === 'convert'));
  assert.match(assets.description, /convert an image attachment to a mesh/);

  const kinds = defs.kinds.oneOf.map((variant) => variant.properties.kind.const);
  assert.deepEqual(kinds, [
    'ik',
    'transform',
    'look_at',
    'rotation_limit',
    'spring_bone',
    'foot_lock',
    'two_bone_ik',
    'copy_transform',
    'bone_path',
    'parameter_driver',
    'weighted_path',
  ]);
  assert.equal(new Set(kinds).size, kinds.length);

  // The parameter driver kind reuses one closed channel enum for both sides, so
  // the nine fields the Rust struct deserializes are the only advertised ones.
  const parameterDriver = defs.kinds.oneOf.find(
    (variant) => variant.properties.kind.const === 'parameter_driver',
  );
  assert.ok(parameterDriver !== undefined, 'tools.json is missing the parameter_driver kind');
  assert.equal(parameterDriver.additionalProperties, false);
  assert.deepEqual(parameterDriver.required, [
    'kind',
    'driver',
    'driver_channel',
    'driver_from',
    'driver_to',
    'target',
    'target_channel',
    'target_from',
    'target_to',
  ]);
  assert.deepEqual(Object.keys(parameterDriver.properties).sort(), [
    'driver',
    'driver_channel',
    'driver_from',
    'driver_to',
    'kind',
    'target',
    'target_channel',
    'target_from',
    'target_to',
  ]);
  assert.deepEqual(parameterDriver.properties.driver_channel, { $ref: '#/$defs/parameter_channel' });
  assert.deepEqual(parameterDriver.properties.target_channel, { $ref: '#/$defs/parameter_channel' });
  assert.deepEqual(defs.parameter_channel, {
    description: 'One local transform component; no world-space or derived value is addressable.',
    enum: ['translation_x', 'translation_y', 'rotation', 'scale_x', 'scale_y'],
    type: 'string',
  });
  for (const field of ['driver', 'target']) {
    assert.deepEqual(parameterDriver.properties[field], { type: 'string' });
  }
  for (const field of ['driver_from', 'driver_to', 'target_from', 'target_to']) {
    assert.deepEqual(parameterDriver.properties[field], { type: 'number' });
  }

  // The bone path constraint is closed and bounded: a contiguous chain, an
  // authored open or closed path, positive spacing and a finite start. The
  // nested path keeps the same closed shape Rust deserializes.
  const bonePath = defs.kinds.oneOf.find(
    (variant) => variant.properties.kind.const === 'bone_path',
  );
  assert.ok(bonePath !== undefined, 'tools.json is missing the bone_path kind');
  assert.equal(bonePath.additionalProperties, false);
  assert.deepEqual(bonePath.required, ['kind', 'chain', 'path', 'spacing', 'start']);
  assert.deepEqual(Object.keys(bonePath.properties).sort(), [
    'chain',
    'kind',
    'mode',
    'path',
    'spacing',
    'start',
  ]);
  // Placement mode is optional and defaults to tangent, so no earlier
  // document needs a schema version bump for it.
  assert.deepEqual(bonePath.properties.mode, {
    description: 'Placement: omitted keeps tangent.',
    enum: ['tangent', 'chain_scale'],
    type: 'string',
  });
  assert.ok(!bonePath.required.includes('mode'), 'placement mode must stay optional');
  assert.equal(bonePath.properties.chain.minItems, 1);
  assert.equal(bonePath.properties.chain.maxItems, 256);
  assert.deepEqual(bonePath.properties.chain.items, { type: 'string' });
  assert.equal(bonePath.properties.spacing.exclusiveMinimum, 0);
  const weightedPath = defs.kinds.oneOf.find(
    (variant) => variant.properties.kind.const === 'weighted_path',
  );
  assert.ok(weightedPath !== undefined, 'tools.json is missing the weighted_path kind');
  assert.deepEqual(weightedPath.properties.mode, bonePath.properties.mode);
  assert.ok(!weightedPath.required.includes('mode'), 'weighted placement mode must stay optional');
  assert.deepEqual(bonePath.properties.path, { $ref: '#/$defs/path' });
  const path = defs.path;
  assert.equal(path.additionalProperties, false);
  assert.deepEqual(path.required, ['start', 'segments']);
  assert.deepEqual(Object.keys(path.properties).sort(), ['closed', 'segments', 'start']);
  assert.deepEqual(path.properties.start, { $ref: '#/$defs/vec2' });
  assert.equal(path.properties.segments.minItems, 1);
  assert.equal(path.properties.segments.maxItems, 4096);
  assert.deepEqual(path.properties.segments.items, { $ref: '#/$defs/path_segment' });
  const segments = defs.path_segment.oneOf;
  assert.deepEqual(
    segments.map((variant) => variant.properties.kind.const),
    ['line', 'cubic'],
  );
  for (const segment of segments) {
    assert.equal(segment.type, 'object');
    assert.equal(segment.additionalProperties, false);
    assert.ok(segment.required.includes('to'));
  }
  // Spring mass is an optional positive number: authored values are bounded and
  // documents that omit it keep the unit-mass default.
  const springBone = defs.kinds.oneOf.find((variant) => variant.properties.kind.const === 'spring_bone');
  assert.deepEqual(springBone.properties.mass, { exclusiveMinimum: 0, type: 'number' });
  assert.ok(!springBone.required.includes('mass'), 'spring mass must stay optional');
  assert.equal(springBone.additionalProperties, false);

  // Two-bone IK limits are optional bounds on the uniform chain scale: an
  // omitted limit keeps the chain rigid, so legacy documents and reachable
  // targets are unaffected.
  const twoBoneIk = defs.kinds.oneOf.find((variant) => variant.properties.kind.const === 'two_bone_ik');
  assert.deepEqual(twoBoneIk.properties.stretch_limit, { minimum: 0, type: 'number' });
  assert.deepEqual(twoBoneIk.properties.squash_limit, { maximum: 1, minimum: 0, type: 'number' });
  assert.ok(!twoBoneIk.required.includes('stretch_limit'), 'stretch limit must stay optional');
  assert.ok(!twoBoneIk.required.includes('squash_limit'), 'squash limit must stay optional');
  assert.deepEqual(twoBoneIk.required, ['kind', 'root', 'mid', 'tip', 'target', 'pole']);
  assert.equal(twoBoneIk.additionalProperties, false);
});

test('the authoring lock command variants stay closed and bounded', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const expected = {
    set_locked_bones: { field: 'nodes', required: ['type', 'nodes'] },
    set_locked_tracks: { field: 'tracks', required: ['type', 'tracks'] },
    set_locked_keys: { field: 'keys', required: ['type', 'keys'] },
    set_locked_time_ranges: { field: 'ranges', required: ['type', 'ranges'] },
  };
  for (const [tag, { field, required }] of Object.entries(expected)) {
    const variant = variants.get(tag);
    assert.ok(variant !== undefined, `tools.json is missing the ${tag} command variant`);
    assert.equal(variant.additionalProperties, false, `${tag} must stay closed`);
    assert.deepEqual(variant.required, required, `${tag} required fields drifted`);
    assert.deepEqual(Object.keys(variant.properties).sort(), [...required].sort(), `${tag} advertises unexpected fields`);
    const list = variant.properties[field];
    assert.equal(list.type, 'array', `${tag}.${field} must be an array`);
    // An unlock is an empty list, so the array itself has no minimum.
    assert.equal(Object.hasOwn(list, 'minItems'), false, `${tag}.${field} must allow the empty unlock list`);
    assert.equal(list.maxItems, 65536, `${tag}.${field} must stay bounded`);
    if (list.items.$ref) {
      const name = list.items.$ref.slice('#/$defs/'.length);
      assert.ok(Object.hasOwn(defs, name), `${tag} references missing $defs.${name}`);
    } else {
      assert.deepEqual(list.items, { type: 'string' }, `${tag}.${field} items drifted`);
    }
  }
  assert.deepEqual(defs.locked_track.required, ['clip', 'node']);
  assert.deepEqual(defs.locked_key.required, ['clip', 'node', 'channel', 'time_s']);
  assert.deepEqual(defs.locked_time_range.required, ['clip', 'start_s', 'end_s']);
  for (const name of ['locked_track', 'locked_key', 'locked_time_range']) {
    assert.equal(defs[name].additionalProperties, false, `${name} must stay closed`);
  }
  assert.deepEqual(defs.locked_key.properties.channel, { $ref: '#/$defs/ch' });
  for (const tag of Object.keys(expected)) {
    assert.match(apply.description, new RegExp(tag), `${tag} must stay discoverable`);
  }
});

test('the mesh weight command variants stay closed, bounded and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const expected = {
    set_mesh_vertex_weights: ['type', 'slot', 'attachment', 'vertices', 'bone_influences'],
    assign_automatic_mesh_weights: ['type', 'slot', 'attachment', 'chain', 'vertices', 'locks'],
    normalize_mesh_weights: ['type', 'slot', 'attachment', 'vertices', 'locks'],
    smooth_mesh_weights: [
      'type',
      'slot',
      'attachment',
      'vertices',
      'locks',
      'iterations',
      'strength',
      'prune_threshold',
    ],
    prune_mesh_weights: ['type', 'slot', 'attachment', 'vertices', 'locks', 'threshold'],
    set_mesh_weight_locks: ['type', 'slot', 'attachment'],
  };
  for (const [tag, required] of Object.entries(expected)) {
    const variant = variants.get(tag);
    assert.ok(variant !== undefined, `tools.json is missing the ${tag} command variant`);
    assert.deepEqual(variant.required, required, `${tag} required fields drifted`);
    assert.equal(variant.additionalProperties, false, `${tag} must stay closed`);
    // `set_mesh_weight_locks` defaults `locks` to an empty list in Rust, so the
    // advertised schema leaves that one field optional.
    const optional = tag === 'set_mesh_weight_locks' ? ['locks'] : [];
    assert.deepEqual(Object.keys(variant.properties).sort(), [...required, ...optional].sort(), `${tag} advertises unexpected fields`);
    const meshField = variant.properties.vertices ?? variant.properties.locks;
    const resolved = meshField.$ref.slice('#/$defs/'.length);
    assert.ok(Object.hasOwn(defs, resolved), `${tag} references missing $defs.${resolved}`);
  }

  // Bounded target scanning: every mesh list a command names carries a bound,
  // so one request cannot hand the server an unbounded target scan. Rust stays
  // the authority on shape, ranges and per-vertex sums.
  const bound = 65536;
  const vertexIndex = resolveRef(defs, defs.vertices.items);
  assert.equal(defs.vertices.maxItems, bound);
  assert.equal(vertexIndex.type, 'integer');
  // A selection is non-empty and stays inside the u16 mesh index space.
  assert.equal(defs.vertices.minItems, 1);
  assert.equal(vertexIndex.minimum, 0);
  assert.equal(vertexIndex.maximum, 65535);
  assert.equal(defs.bone_influences.minItems, 1);
  assert.equal(defs.bone_influences.items.properties.weights.minItems, 1);
  const weight = resolveRef(defs, defs.bone_influences.items.properties.weights.items);
  assert.equal(weight.minimum, 0);
  assert.equal(weight.maximum, 1);
  // Boolean locks for the three commands that pin existing weights, optional
  // numeric locks for automatic assignment (`Vec<Vec<Option<f64>>>`).
  assert.equal(defs.locks.maxItems, bound);
  assert.deepEqual(defs.locks.items.items, { type: 'boolean' });
  assert.equal(defs.optional_locks.maxItems, bound);
  assert.deepEqual(defs.optional_locks.items.items, {
    maximum: 1,
    minimum: 0,
    type: ['number', 'null'],
  });
  assert.equal(defs.vertex_locks.maxItems, bound);
  assert.equal(defs.vertex_locks.items.required.includes('vertices'), true);
  assert.deepEqual(defs.vertex_locks.items.properties.vertices, { $ref: '#/$defs/vertices' });
  for (const name of ['vertices', 'bone_influences', 'locks', 'optional_locks', 'vertex_locks']) {
    assert.equal(typeof defs[name].description, 'string', `${name} must stay discoverable`);
    assert.ok(defs[name].description.length > 20, `${name} description is too thin`);
  }
  assert.deepEqual(variants.get('assign_automatic_mesh_weights').properties.locks, {
    $ref: '#/$defs/optional_locks',
  });
  for (const tag of ['normalize_mesh_weights', 'smooth_mesh_weights', 'prune_mesh_weights']) {
    assert.deepEqual(variants.get(tag).properties.locks, { $ref: '#/$defs/locks' }, tag);
  }
  assert.deepEqual(variants.get('smooth_mesh_weights').properties.iterations, {
    maximum: 4294967295,
    minimum: 0,
    type: 'integer',
  });
  for (const variant of variants.values()) {
    for (const field of ['vertices', 'chain', 'locks', 'bone_influences']) {
      const property = variant.properties[field];
      if (property === undefined) continue;
      const schema = property.$ref === undefined ? property : defs[property.$ref.slice('#/$defs/'.length)];
      assert.ok(
        Number.isSafeInteger(schema.maxItems) && schema.maxItems > 0,
        `${variant.properties.type.const}.${field} must carry a bounded maxItems`,
      );
    }
  }
});

test('the mesh deform command variants stay closed and bounded', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const expected = {
    set_mesh_deform_key: ['type', 'clip', 'attachment', 'time_s'],
    move_mesh_deform_key: ['type', 'clip', 'attachment', 'from_time_s', 'to_time_s'],
    remove_mesh_deform_key: ['type', 'clip', 'attachment', 'time_s'],
  };
  for (const [tag, required] of Object.entries(expected)) {
    const variant = variants.get(tag);
    assert.ok(variant !== undefined, `tools.json is missing the ${tag} command variant`);
    assert.deepEqual(variant.required, required, `${tag} required fields drifted`);
    assert.equal(variant.additionalProperties, false, `${tag} must stay closed`);
    // `offsets` and `interpolation` are optional, so the advertised field set is
    // the required list plus exactly those two on the upsert command.
    const optional = tag === 'set_mesh_deform_key' ? ['offsets', 'interpolation'] : [];
    assert.deepEqual(
      Object.keys(variant.properties).sort(),
      [...required, ...optional].sort(),
      `${tag} advertises unexpected fields`,
    );
  }

  // The sparse list is bounded like every other mesh list, and each entry names
  // one vertex of the addressed mesh inside the u16 index space.
  const set = variants.get('set_mesh_deform_key');
  assert.deepEqual(set.properties.offsets, {
    items: { $ref: '#/$defs/offset' },
    maxItems: 65536,
    type: 'array',
  });
  assert.deepEqual(set.properties.interpolation, { $ref: '#/$defs/interp' });
  assert.deepEqual(defs.offset.required, ['offset', 'vertex']);
  assert.deepEqual(defs.offset.properties.offset, { $ref: '#/$defs/vec2' });
  assert.deepEqual(defs.offset.properties.vertex, {
    maximum: 65535,
    minimum: 0,
    type: 'integer',
  });
  assert.equal(defs.offset.additionalProperties, false);
  // The deform commands address a track by clip and attachment, never by slot.
  for (const variant of variants.values()) {
    if (!String(variant.properties.type.const).endsWith('_mesh_deform_key')) continue;
    assert.equal(variant.properties.slot, undefined, `${variant.properties.type.const} must not name a slot`);
  }
});

test('the mesh vertex command variants stay closed, bounded and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const expected = {
    move_mesh_vertex: ['type', 'slot', 'attachment', 'vertex', 'position'],
    insert_mesh_vertex: ['type', 'slot', 'attachment', 'triangle', 'position'],
    remove_mesh_vertex: ['type', 'slot', 'attachment', 'vertex'],
  };
  for (const [tag, required] of Object.entries(expected)) {
    const variant = variants.get(tag);
    assert.ok(variant !== undefined, `tools.json is missing the ${tag} command variant`);
    assert.deepEqual(variant.required, required, `${tag} required fields drifted`);
    assert.equal(variant.additionalProperties, false, `${tag} must stay closed`);
    assert.deepEqual(Object.keys(variant.properties).sort(), [...required].sort(), `${tag} advertises unexpected fields`);
    if (variant.properties.position !== undefined) {
      assert.deepEqual(variant.properties.position, { $ref: '#/$defs/vec2' }, `${tag} position must be a vec2`);
    }
    if (variant.properties.vertex !== undefined) {
      assert.deepEqual(
        resolveRef(defs, variant.properties.vertex),
        { maximum: 65535, minimum: 0, type: 'integer' },
        `${tag} vertex must stay inside the u16 index space`,
      );
    }
    if (variant.properties.triangle !== undefined) {
      assert.deepEqual(
        resolveRef(defs, variant.properties.triangle),
        { maximum: 4294967295, minimum: 0, type: 'integer' },
        `${tag} triangle must stay inside the u32 index space`,
      );
    }
  }
});

test('the mesh diagonal command variant stays closed, bounded and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const flip = variants.get('flip_mesh_diagonal');
  assert.ok(flip !== undefined, 'tools.json is missing the flip_mesh_diagonal command variant');
  // A flip addresses one existing interior edge, so the pair is exact and both
  // endpoints stay inside the u16 mesh index space.
  assert.deepEqual(flip.required, ['type', 'slot', 'attachment', 'edge']);
  assert.equal(flip.additionalProperties, false, 'flip_mesh_diagonal must stay closed');
  assert.deepEqual(Object.keys(flip.properties).sort(), ['attachment', 'edge', 'slot', 'type']);
  assert.deepEqual(flip.properties.edge, {
    items: { maximum: 65535, minimum: 0, type: 'integer' },
    maxItems: 2,
    minItems: 2,
    type: 'array',
  });
  assert.deepEqual(resolveRef(defs, flip.properties.edge.items), {
    maximum: 65535,
    minimum: 0,
    type: 'integer',
  });
});

test('the corrective shape command variants stay closed, bounded and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));

  // Both commands address one named shape on one mesh attachment: a corrective
  // is keyed by attachment, never by slot or clip, and its id is a plain string
  // because the document crate owns the identifier grammar.
  const set = variants.get('set_mesh_corrective_shape');
  assert.ok(set !== undefined, 'tools.json is missing the set_mesh_corrective_shape command variant');
  assert.deepEqual(set.required, ['type', 'attachment', 'shape']);
  assert.equal(set.additionalProperties, false, 'set_mesh_corrective_shape must stay closed');
  assert.deepEqual(Object.keys(set.properties).sort(), ['attachment', 'shape', 'type']);
  assert.deepEqual(set.properties.shape, { $ref: '#/$defs/corrective_shape' });

  const remove = variants.get('remove_mesh_corrective_shape');
  assert.ok(remove !== undefined, 'tools.json is missing the remove_mesh_corrective_shape command variant');
  assert.deepEqual(remove.required, ['type', 'attachment', 'shape']);
  assert.equal(remove.additionalProperties, false, 'remove_mesh_corrective_shape must stay closed');
  assert.deepEqual(Object.keys(remove.properties).sort(), ['attachment', 'shape', 'type']);
  assert.deepEqual(remove.properties.shape, { type: 'string' });

  // The shape definition is closed, bounds both arc endpoints to the degree
  // range the document validates and reuses the shared bounded offset list.
  const shape = defs.corrective_shape;
  assert.equal(shape.additionalProperties, false);
  assert.deepEqual(shape.required, ['id', 'driver', 'from_deg', 'to_deg']);
  assert.deepEqual(Object.keys(shape.properties).sort(), [
    'driver',
    'from_deg',
    'id',
    'name',
    'offsets',
    'to_deg',
  ]);
  assert.deepEqual(shape.properties.id, { type: 'string' });
  assert.deepEqual(shape.properties.driver, { type: 'string' });
  assert.deepEqual(shape.properties.name, { default: '', type: 'string' });
  for (const field of ['from_deg', 'to_deg']) {
    assert.deepEqual(
      shape.properties[field],
      { maximum: 180, minimum: -180, type: 'number' },
      `${field} must stay inside the authored degree range`,
    );
  }
  assert.deepEqual(shape.properties.offsets, {
    items: { $ref: '#/$defs/offset' },
    maxItems: 65536,
    type: 'array',
  });
  assert.match(shape.description, /corrective shape/i);
});

test('the two-bone switch command variants stay closed and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(
    defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]),
  );

  // Both switches address one clip frame and one named two-bone constraint:
  // the chain and target come from the constraint, never from the request.
  for (const tag of ['switch_two_bone_ik_to_fk', 'switch_two_bone_fk_to_ik']) {
    const variant = variants.get(tag);
    assert.ok(variant !== undefined, `tools.json is missing the ${tag} command variant`);
    assert.deepEqual(variant.required, ['type', 'clip', 'constraint', 'time_s']);
    assert.equal(variant.additionalProperties, false, `${tag} must stay closed`);
    assert.deepEqual(Object.keys(variant.properties).sort(), [
      'clip',
      'constraint',
      'time_s',
      'type',
    ]);
    // Every field is required in Rust: the frame, clip and constraint have no
    // defaults, so the advertisement must not offer to omit them.
    assert.deepEqual(variant.properties.clip, { type: 'string' });
    assert.deepEqual(variant.properties.constraint, { type: 'string' });
    assert.deepEqual(variant.properties.time_s, { type: 'number' });
  }

  // The apply description names both switches and the state refusals the
  // document crate enforces, so discovery can choose the direction without
  // reading the full guide.
  assert.match(apply.description, /switch_two_bone_ik_to_fk/);
  assert.match(apply.description, /switch_two_bone_fk_to_ik/);
  assert.match(apply.description, /refuse/i);
});

test('animator_view is bridge-only and carries the editor view schema verbatim', () => {
  const view = tools.find((tool) => tool.name === 'animator_view');
  assert.ok(view !== undefined, 'tools.json is missing animator_view');
  assert.deepEqual(view.inputSchema, viewSchema);
  assert.equal(STANDALONE_TOOL_NAMES.includes('animator_view'), false);
  assert.equal(BRIDGE_ONLY_TOOL_NAMES.includes('animator_view'), true);
  // A future bridge tool is a name addition: neither list is a fixed pair.
  assert.ok(BRIDGE_ONLY_TOOL_NAMES.length >= 3);
});

/** One editor bridge input schema, the source its tool advertises verbatim. */
function editorSchema(name) {
  return JSON.parse(
    readFileSync(new URL(`../../editor/src/bridge/${name}.schema.json`, import.meta.url), 'utf8'),
  );
}

test('the shared asset tool and the bridge library and screenshot tools carry the editor schemas verbatim', () => {
  for (const [toolName, schemaName] of [
    ['animator_assets', 'assets'],
    ['animator_library', 'library'],
    ['animator_screenshot', 'screenshot'],
  ]) {
    const tool = tools.find((entry) => entry.name === toolName);
    assert.ok(tool !== undefined, `tools.json is missing ${toolName}`);
    assert.deepEqual(tool.inputSchema, editorSchema(schemaName));
    assert.equal(STANDALONE_TOOL_NAMES.includes(toolName), false);
    assert.ok(tool.description.length > 20, `${toolName} description is too thin`);
  }
  for (const toolName of SHARED_TOOL_NAMES) {
    assert.equal(BRIDGE_ONLY_TOOL_NAMES.includes(toolName), false, `${toolName} is live in both modes`);
  }
  for (const toolName of ['animator_library', 'animator_screenshot']) {
    assert.equal(BRIDGE_ONLY_TOOL_NAMES.includes(toolName), true);
  }
});

test('the slot range mask command variants stay closed, bounded and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const set = variants.get('set_slot_range_mask');
  const remove = variants.get('remove_slot_range_mask');
  assert.ok(set !== undefined, 'tools.json is missing the set_slot_range_mask command variant');
  assert.ok(remove !== undefined, 'tools.json is missing the remove_slot_range_mask command variant');
  // The upsert names its id, bone and inclusive slot range; `name` and `invert`
  // default in Rust, so the advertised schema leaves them optional.
  assert.deepEqual(set.required, ['type', 'bone', 'first', 'id', 'last']);
  assert.equal(set.additionalProperties, false);
  assert.deepEqual(Object.keys(set.properties).sort(), [
    'bone',
    'first',
    'id',
    'invert',
    'last',
    'name',
    'polygon',
    'type',
  ]);
  assert.deepEqual(set.properties.name, { default: '', type: 'string' });
  assert.deepEqual(set.properties.invert, { default: false, type: 'boolean' });
  // A polygon needs three points and reuses the shared vec2 shape under the
  // same 65536-entry bound as every other mesh-sized list.
  assert.deepEqual(set.properties.polygon, {
    items: { $ref: '#/$defs/vec2' },
    maxItems: 65536,
    minItems: 3,
    type: 'array',
  });
  assert.ok(Object.hasOwn(defs, 'vec2'), 'the polygon reference needs $defs.vec2');
  assert.deepEqual(remove.required, ['type', 'id']);
  assert.equal(remove.additionalProperties, false);
  assert.deepEqual(Object.keys(remove.properties).sort(), ['id', 'type']);
  // Discovery names both commands so an agent can author, inspect and remove a
  // mask from the ordinary apply surface without a seventeenth-plus tool.
  assert.match(apply.description, /set_slot_range_mask/);
  assert.match(apply.description, /remove_slot_range_mask/);
});

test('the symmetric pair commands and inspect symmetry mode stay closed and complete', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  for (const tag of ['set_symmetric_pair', 'remove_symmetric_pair']) {
    const variant = variants.get(tag);
    assert.ok(variant !== undefined, `tools.json is missing the ${tag} command variant`);
    assert.deepEqual(variant.required, ['left', 'right', 'type']);
    assert.equal(variant.additionalProperties, false);
    assert.deepEqual(Object.keys(variant.properties).sort(), ['left', 'right', 'type']);
    assert.deepEqual(variant.properties.left, { $ref: '#/$defs/objectRef' });
    assert.deepEqual(variant.properties.right, { $ref: '#/$defs/objectRef' });
  }
  assert.match(apply.description, /set_symmetric_pair/);
  assert.match(apply.description, /remove_symmetric_pair/);

  // Every one of the eleven typed object references is a closed variant whose
  // required fields are exactly its kind tag and stable id field; events carry
  // their owning clip and textures address an asset.
  const kinds = [
    ['node', 'node'],
    ['slot', 'slot'],
    ['skin', 'skin'],
    ['attachment', 'attachment'],
    ['layer', 'layer'],
    ['mask', 'mask'],
    ['constraint', 'constraint'],
    ['clip', 'clip'],
    ['pose', 'pose'],
    ['event', 'event'],
    ['texture', 'asset'],
  ];
  const objectRef = defs.objectRef;
  assert.equal(objectRef.oneOf.length, kinds.length);
  for (const [index, [kind, field]] of kinds.entries()) {
    const variant = objectRef.oneOf[index];
    assert.equal(variant.additionalProperties, false, kind);
    assert.equal(variant.properties.kind.const, kind);
    const required = kind === 'event' ? ['clip', 'event', 'kind'] : ['kind', field];
    assert.deepEqual(variant.required, required);
    assert.deepEqual(Object.keys(variant.properties).sort(), [...required].sort());
    for (const key of required) {
      if (key === 'kind') continue;
      assert.equal(variant.properties[key].type, 'string', `${kind}.${key}`);
    }
  }

  const inspect = tools.find((tool) => tool.name === 'animator_inspect');
  assert.deepEqual(inspect.inputSchema.properties.mode.enum, [
    'summary',
    'snapshot',
    'order',
    'limits',
    'contact_points',
    'symmetry',
    'rig',
    'contact_windows',
    'clip_notes',
    'clip_keys',
  ]);
  assert.deepEqual(inspect.inputSchema.properties.channels, {
    description: 'clip_keys channels; default all four.',
    items: {
      enum: ['translation', 'rotation', 'scale', 'shear'],
    },
    maxItems: 4,
    minItems: 1,
    type: 'array',
    uniqueItems: true,
  });
  assert.equal(
    inspect.inputSchema.properties.cursor.type,
    'string',
    'clip_notes pages continue from an opaque cursor',
  );
  assert.deepEqual(inspect.inputSchema.properties.target, { $ref: '#/$defs/objectRef' });
  assert.deepEqual(inspect.inputSchema.properties.candidates, {
    items: { $ref: '#/$defs/objectRef' },
    maxItems: 256,
    type: 'array',
  });
  assert.equal(inspect.inputSchema.properties.suffixes.maxItems, 32);
  assert.deepEqual(inspect.inputSchema.properties.suffixes.items, { $ref: '#/$defs/suffixPair' });
  assert.equal(inspect.inputSchema.$defs.suffixPair.additionalProperties, false);
  assert.deepEqual(inspect.inputSchema.$defs.suffixPair.required, ['from', 'to']);
  assert.deepEqual(inspect.inputSchema.properties.limit, {
    default: 64,
    maximum: 256,
    minimum: 1,
    type: 'integer',
  });
  assert.equal(inspect.inputSchema.additionalProperties, false);
  assert.match(inspect.description, /symmetric pairs/);
});

test('animator_patch advertises closed build_skeleton anchors and links', () => {
  const patch = tools.find((tool) => tool.name === 'animator_patch');
  assert.ok(patch !== undefined, 'tools.json is missing animator_patch');
  assert.match(patch.description, /build_skeleton/);
  const build = patch.inputSchema.properties.operations.items.oneOf.find(
    (entry) => entry.properties.op.const === 'build_skeleton',
  );
  assert.ok(build !== undefined, 'tools.json is missing the build_skeleton operation');
  assert.equal(build.additionalProperties, false);
  assert.deepEqual(build.required, ['op', 'anchors', 'links']);
  assert.deepEqual(Object.keys(build.properties).sort(), ['anchors', 'links', 'op']);
  assert.deepEqual(build.properties.anchors, {
    items: { $ref: '#/$defs/anchor' },
    maxItems: 256,
    minItems: 1,
    type: 'array',
  });
  assert.deepEqual(build.properties.links, {
    items: { $ref: '#/$defs/link' },
    maxItems: 256,
    type: 'array',
  });
  const defs = patch.inputSchema.$defs;
  assert.deepEqual(defs.anchor, {
    additionalProperties: false,
    properties: {
      id: { $ref: '#/$defs/id' },
      x: { type: 'number' },
      y: { type: 'number' },
    },
    required: ['id', 'x', 'y'],
    type: 'object',
  });
  assert.deepEqual(defs.link, {
    additionalProperties: false,
    properties: {
      child: { $ref: '#/$defs/id' },
      parent: { $ref: '#/$defs/id' },
    },
    required: ['parent', 'child'],
    type: 'object',
  });
});

test('the contact point command variants and inspect mode stay closed and discoverable', () => {
  const apply = tools.find((tool) => tool.name === 'animator_apply');
  const defs = apply.inputSchema.$defs;
  const variants = new Map(defs.command.oneOf.map((variant) => [variant.properties.type.const, variant]));
  const set = variants.get('set_contact_point');
  const remove = variants.get('remove_contact_point');
  assert.ok(set !== undefined, 'tools.json is missing the set_contact_point command variant');
  assert.ok(remove !== undefined, 'tools.json is missing the remove_contact_point command variant');
  // `name` defaults to empty in Rust; id, node, kind and local are required.
  assert.deepEqual(set.required, ['type', 'id', 'node', 'kind', 'local']);
  assert.equal(set.additionalProperties, false);
  assert.deepEqual(Object.keys(set.properties).sort(), [
    'id',
    'kind',
    'local',
    'name',
    'node',
    'type',
  ]);
  assert.deepEqual(set.properties.name, { default: '', type: 'string' });
  assert.deepEqual(set.properties.kind, {
    enum: ['contact', 'support'],
    type: 'string',
  });
  assert.deepEqual(set.properties.local, { $ref: '#/$defs/vec2' });
  assert.ok(Object.hasOwn(defs, 'vec2'), 'the local point reference needs $defs.vec2');
  assert.deepEqual(remove.required, ['type', 'id']);
  assert.equal(remove.additionalProperties, false);
  assert.deepEqual(Object.keys(remove.properties).sort(), ['id', 'type']);
  assert.match(apply.description, /set_contact_point/);
  assert.match(apply.description, /remove_contact_point/);
  const inspect = tools.find((tool) => tool.name === 'animator_inspect');
  assert.ok(inspect.inputSchema.properties.mode.enum.includes('contact_points'));
  assert.ok(inspect.inputSchema.properties.mode.enum.includes('rig'));
});

test('animator_preview exposes closed overlay and bounded frame options', () => {
  const preview = tools.find((tool) => tool.name === 'animator_preview');
  assert.ok(preview, 'tools.json is missing animator_preview');
  const schema = preview.inputSchema;
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.anyOf, [{ required: ['times_s'] }, { required: ['frames'] }]);
  assert.deepEqual(Object.keys(schema.properties).sort(), [
    'bones',
    'cell_height',
    'cell_width',
    'clip',
    'columns',
    'frames',
    'node',
    'overlays',
    'skin',
    'times_s',
  ]);
  const overlays = schema.properties.overlays;
  assert.deepEqual(overlays.items.enum, [
    'bones',
    'motion_path',
    'speed_path',
    'speed',
    'silhouette_balance',
    'silhouette',
    'balance',
  ]);
  assert.equal(overlays.uniqueItems, true);
  assert.equal(overlays.minItems, 1);
  assert.equal(overlays.maxItems, 4);
  assert.deepEqual(schema.properties.frames.items, {
    maximum: 1000000,
    minimum: 0,
    type: 'integer',
  });
  assert.equal(schema.properties.frames.minItems, 1);
  assert.equal(schema.properties.frames.maxItems, 12);
  assert.equal(schema.properties.node.minLength, 1);
  assert.equal(schema.properties.node.maxLength, 128);
});
test('bridge preview validation accepts bounded frames and closed diagnostic overlays', () => {
  assert.deepEqual(previewTimesIfValid({ times_s: [0, 0.5] }), { times_s: [0, 0.5] });
  assert.deepEqual(previewTimesIfValid({ frames: [0, 12, 24] }), { times_s: [0, 0.5, 1] });
  assert.deepEqual(
    previewTimesIfValid({
      times_s: [0],
      overlays: ['bones', 'motion_path', 'silhouette_balance'],
      node: 'forearm.R',
    }),
    { times_s: [0] },
  );
  assert.deepEqual(previewTimesIfValid({ frames: [24], overlays: ['speed_path', 'balance'] }), { times_s: [1] });
  for (const invalid of [
    {},
    { times_s: [0], frames: [0] },
    { frames: [] },
    { frames: new Array(13).fill(0) },
    { frames: [-1] },
    { frames: [0.5] },
    { frames: [1000001] },
    { frames: ['0'] },
    { times_s: [0], overlays: [] },
    { times_s: [0], overlays: ['bones', 'bones'] },
    { times_s: [0], overlays: ['unknown'] },
    { times_s: [0], overlays: new Array(5).fill('bones') },
    { times_s: [0], overlays: 'bones' },
    { times_s: [0], node: '' },
    { times_s: [0], node: 'x'.repeat(129) },
    { times_s: [0], node: null },
    { times_s: [0], extra: true },
  ]) {
    assert.equal(previewTimesIfValid(invalid), null, JSON.stringify(invalid));
  }
  const expected = previewTimesIfValid({ frames: [0, 12] });
  assert.equal(
    validPreviewSuccessText(
      JSON.stringify({ ok: true, revision: 3, times_s: [0, 0.5] }),
      expected.times_s,
    ),
    true,
  );
});
test('the advertised list stays inside its size budget', () => {
  const legacyCount = STANDALONE_TOOL_NAMES.length;
  const additiveCount = TARGET_TOOL_NAMES.length;
  const checkpointCount = CHECKPOINT_TOOL_NAMES.length;
  const reachCount = REACH_TOOL_NAMES.length;
  const variantCount = VARIANT_TOOL_NAMES.length;
  // Two standalone-only tools live in this block; each is budgeted on its own.
  const nativeCount = STANDALONE_ONLY_TOOL_NAMES.length;
  const motionCount = MOTION_TOOL_NAMES.length;
  const standalone = JSON.stringify(tools.slice(0, legacyCount));
  const additive = JSON.stringify(tools.slice(legacyCount, legacyCount + additiveCount));
  const checkpoint = JSON.stringify(
    tools.slice(legacyCount + additiveCount, legacyCount + additiveCount + checkpointCount),
  );
  const reach = JSON.stringify(
    tools.slice(
      legacyCount + additiveCount + checkpointCount,
      legacyCount + additiveCount + checkpointCount + reachCount,
    ),
  );
  const variant = JSON.stringify(
    tools.slice(
      legacyCount + additiveCount + checkpointCount + reachCount,
      legacyCount + additiveCount + checkpointCount + reachCount + variantCount,
    ),
  );
  const native = JSON.stringify(
    tools.filter((tool) => tool.name === 'animator_native_preview'),
  );
  const library = JSON.stringify(
    tools.filter((tool) => tool.name === 'animator_motion_library'),
  );
  // The parametric motion tool is advertised alone in standalone mode and is
  // budgeted on its own 2 KiB increment like the other additive owners.
  const motion = JSON.stringify(tools.filter((tool) => MOTION_TOOL_NAMES.includes(tool.name)));
  assert.equal(motionCount, 1);
  // The nine legacy tools keep one compact shared `$defs` block with every
  // command variant closed and bounded. It carries the mesh weight, linked
  // mesh, mesh vertex, sparse mesh deformation, mesh diagonal flip, mesh
  // triangle diagnostic, bone path constraint, authored path, pose corrective
  // shape families, the schema v3 parameter driver family, the independent
  // rotation/scale inheritance flags, the slot blend mode reference, the two
  // closed slot range mask command variants that add the schema v4 authoring
  // surface, the optional two-bone IK stretch and squash limits, the two
  // single-frame two-bone IK/FK switch variants, the closed
  // `set_node_inheritance` and `set_node_parent` commands with the patch node
  // flags, the two object annotation patch operations, the jerk issue
  // threshold, and the `animator_apply` preview switch that proposes a batch
  // without writing it. Each branch met the ceiling on its own; the merged list
  // carries the slot range mask variants, the reparent command, the switch
  // names, the annotation read kind and patch operations, the jerk threshold,
  // the preview switch and the read-only `animator_inspect` `limits` mode, with
  // each closed definition kept intact, now including the two closed symmetric
  // pair commands, the shared typed `objectRef` definition, the read-only
  // `symmetry` inspection mode, the two closed contact point commands, the
  // optional two-variant comparison arguments, and the closed `build_skeleton`
  // anchor and link shapes. Compact shared descriptions keep the pre-merge list
  // at 31086 B. The four closed authoring lock command variants with their three
  // closed address shapes add 1712 B, and the closed motion-variant request,
  // its channel and support shapes plus the interval-bake command add 1690 B,
  // so the merged nine-tool list measures 34488 B inside 34 KiB (34816 B, 328 B
  // of headroom) rather than dropping any definition from discovery; the next
  // addition must reclaim bytes. The typed layer-scoped selected-edit command now
  // adds its closed proposed-edit and selection shapes (1836 B) and raises the
  // legacy ceiling to 36 KiB; that definition is discoverable rather than hidden
  // behind the scope gate. The rig summary mode adds only its enum member
  // and reuses the existing `limit` property while the inspect description was
  // tightened to keep that headroom. The fourth transform channel adds one
  // optional `shear` property to the shared transform shape, and the optional
  // dark end of the slot tint reuses the nullable tint reference in the slot
  // create and update shapes. The `clip_mask` create, update and delete
  // operations plus the two closed outline shapes add their own bytes, so the
  // additive list measures 11679 B inside 12 KiB (12288 B, 609 B of headroom)
  // rather than hiding either family from discovery. The slot tint reference
  // and its two closed create/update uses fit by compacting the two target
  // tool descriptions; the next addition there must reclaim bytes.
  //
  // The checkpoint, IK reach and motion-variant tools are advertised in both
  // modes and their definitions are shared, so each is budgeted on its own
  // 2 KiB increment instead of being folded into either mode's ceiling. The
  // checkpoint comparison fields measure 1857 B (191 B of headroom), the reach
  // tool 1095 B (953 B) and the variant tool 1667 B (381 B), so a future change
  // to any schema has to stay inside that separate cap.
  //
  // The bridge projection, which repeats the document, switch, mask,
  // annotation, build_skeleton, preview, analyze threshold, limit-reading,
  // symmetry, contact-point and authoring-lock schemas for the bridge-only
  // tools, measures 57860 B for the full twenty-tool list inside 57 KiB
  // (58368 B, 508 B of headroom). The shared checkpoint (1857 B), IK reach
  // (1095 B) and motion-variant (1667 B) tools are each budgeted on their own
  // incremental listing cap instead of raising that blanket ceiling: appending
  // checkpoint gives 57880 B, appending reach 58974 B and appending variants
  // the full list at 62476 B, i.e. 52 KiB plus the documented 2 KiB checkpoint,
  // 2 KiB reach and 2 KiB variant caps. The lock family stays inside the merged
  // legacy ceiling rather than the bridge one. The stage screenshot's overlay
  // that projection, which measured 61352 B and therefore raised the bridge
  // ceiling to 60 KiB (61440 B, 88 B of headroom). The four keyed path
  // placement and deformation commands plus their closed sparse-offset shape
  // now add their own arm to each projection, so both ceilings take the same
  // one-time step: the legacy list measures 40028 B inside 40 KiB (40960 B)
  // and the bridge list 62468 B inside 62 KiB (63488 B). The animated mask key
  // commands and the `clip_mask` target operations add their own arms to both
  // (65536 B); the legacy list still fits below 40 KiB. The additive
  // 0433b5e reads and the bounded analyze issues page plus the opt-in
  // correction delta raise both projections; the aggregated
  // `animator_analyze` report mode then adds one closed, opt-in `report`
  // member object with six properties and one enum value next to the bounded
  // issues page on the same tool, so the merged lists measure 41791 B in the
  // legacy projection and 66153 B in the bridge projection. Both stay inside
  // the 41 KiB (41984 B) and 65 KiB (66560 B) steps the two read-only analyze
  // surfaces already needed instead of dropping either definition.
  //
  // The anticipation and follow-through generator kinds then add their two
  // closed request arms to the `animator_generate` definition, 941 B measured
  // on the legacy projection and 926 B on the bridge one, so the composed
  // lists measure 42732 B and 67094 B. Each ceiling takes one measured 1 KiB
  // step, to 42 KiB (43008 B) and 66 KiB (67584 B), instead of dropping a
  // kind or a definition.
  //
  // The opt-in `animator_apply` `motion_repair` member then adds one compact
  // description and a shared `sample_count` shape (274 B measured on the apply
  // definition) to both projections, so both stay under the same 42 KiB and
  // 66 KiB ceilings without another step instead of hiding the repair switch.
  //
  // The planted gait controls on `walk_cycle` add their closed request members
  // The planted gait controls on `walk_cycle` add their closed request members
  // to the `animator_generate` definition in both projections, and the merged
  // motion, cross-rig and filesystem library surfaces widen both lists too, so
  // the legacy list takes one measured 1 KiB step, to 43 KiB (44032 B),
  // instead of dropping the gait, a library action or a definition. The
  // standalone `animator_assets` branches then join the one shared schema on
  // the bridge projection only and keep one compatible schema instead of a
  // second tool name, so that ceiling takes the measured step to 78 KiB
  // (79872 B).
  const legacyKiB = 43; // 44032 B; the gait and library surfaces widened the lists
  const checkpointKiB = 2; // 2048 B, 191 B of headroom over 1857 B
  const reachKiB = 2; // 2048 B, 953 B of headroom over 1095 B
  const variantKiB = 2; // 2048 B, 381 B of headroom over 1667 B
  const storyboardKiB = 4; // 4096 B, the storyboard planner is a compact closed schema
  const comparisonKiB = 4; // 4096 B, the comparison planner is a compact closed schema
  const nativeKiB = 2; // 2048 B, the native preview is a compact closed schema
  const libraryKiB = 6; // 6144 B, the motion library advertises one closed shape per action
  const bridgeKiB = 78; // 79872 B; the assets, project, motion, gait and library surfaces widen it
  const motionKiB = 2; // 2048 B, the parametric motion tool is a compact closed schema
  const bridgeSurface = tools.filter(
    (tool) =>
      !STANDALONE_ONLY_TOOL_NAMES.includes(tool.name) &&
      !MOTION_TOOL_NAMES.includes(tool.name) &&
      !PROJECT_TOOL_NAMES.includes(tool.name),
  );
  const bridgeTools = bridgeSurface.filter(
    (tool) =>
      !CHECKPOINT_TOOL_NAMES.includes(tool.name) &&
      !REACH_TOOL_NAMES.includes(tool.name) &&
      !VARIANT_TOOL_NAMES.includes(tool.name) &&
      !STORYBOARD_TOOL_NAMES.includes(tool.name) &&
      !COMPARISON_TOOL_NAMES.includes(tool.name),
  );
  const bridge = JSON.stringify(bridgeTools);
  const bridgeWithCheckpoint = JSON.stringify(
    bridgeSurface.filter(
      (tool) =>
        !REACH_TOOL_NAMES.includes(tool.name) &&
        !VARIANT_TOOL_NAMES.includes(tool.name) &&
        !STORYBOARD_TOOL_NAMES.includes(tool.name) &&
        !COMPARISON_TOOL_NAMES.includes(tool.name),
    ),
  );
  const bridgeWithReach = JSON.stringify(
    bridgeSurface.filter(
      (tool) =>
        !VARIANT_TOOL_NAMES.includes(tool.name) &&
        !STORYBOARD_TOOL_NAMES.includes(tool.name) &&
        !COMPARISON_TOOL_NAMES.includes(tool.name),
    ),
  );
  const bridgeWithVariant = JSON.stringify(
    bridgeSurface.filter(
      (tool) =>
        !STORYBOARD_TOOL_NAMES.includes(tool.name) &&
        !COMPARISON_TOOL_NAMES.includes(tool.name),
    ),
  );
  const bridgeWithStoryboard = JSON.stringify(
    bridgeSurface.filter((tool) => !COMPARISON_TOOL_NAMES.includes(tool.name)),
  );
  const bridgeWithAll = JSON.stringify(bridgeSurface);
  const project = JSON.stringify(
    tools.filter((tool) => PROJECT_TOOL_NAMES.includes(tool.name)),
  );
  assert.ok(
    standalone.length < legacyKiB * 1024,
    `legacy standalone tools/list grew to ${standalone.length} B`,
  );
  assert.ok(additive.length < 12 * 1024, `the additive tools grew to ${additive.length} B`);
  assert.ok(
    checkpoint.length < checkpointKiB * 1024,
    `the shared checkpoint tool grew to ${checkpoint.length} B`,
  );
  assert.ok(
    reach.length < reachKiB * 1024,
    `the shared reach tool grew to ${reach.length} B`,
  );
  assert.ok(
    variant.length < variantKiB * 1024,
    `the shared variant tool grew to ${variant.length} B`,
  );
  assert.ok(
    native.length < nativeKiB * 1024,
    `the standalone native preview tool grew to ${native.length} B`,
  );
  assert.ok(motion.length < motionKiB * 1024, `the parametric motion tool grew to ${motion.length} B`);
  assert.ok(
    library.length < libraryKiB * 1024,
    `the standalone motion library tool grew to ${library.length} B`,
  );
  assert.ok(motion.length < motionKiB * 1024, `the parametric motion tool grew to ${motion.length} B`);
  assert.ok(
    project.length < 3 * 1024,
    `the standalone project tool grew to ${project.length} B`,
  );
  assert.ok(bridge.length < bridgeKiB * 1024, `bridge tools/list grew to ${bridge.length} B`);
  // The slice wraps one definition in array brackets; appending it to another
  // array replaces those brackets with one separator.
  assert.equal(bridgeWithCheckpoint.length - bridge.length, checkpoint.length - 1);
  assert.ok(
    bridgeWithCheckpoint.length - bridge.length < checkpointKiB * 1024,
    `the checkpoint increment grew to ${bridgeWithCheckpoint.length - bridge.length} B`,
  );
  assert.equal(bridgeWithReach.length - bridgeWithCheckpoint.length, reach.length - 1);
  assert.ok(
    bridgeWithReach.length - bridgeWithCheckpoint.length < reachKiB * 1024,
    `the reach increment grew to ${bridgeWithReach.length - bridgeWithCheckpoint.length} B`,
  );
  assert.equal(bridgeWithVariant.length - bridgeWithReach.length, variant.length - 1);
  assert.ok(
    bridgeWithVariant.length - bridgeWithReach.length < variantKiB * 1024,
    `the variant increment grew to ${bridgeWithVariant.length - bridgeWithReach.length} B`,
  );
  const storyboard = JSON.stringify(
    tools.filter((tool) => STORYBOARD_TOOL_NAMES.includes(tool.name)),
  );
  assert.equal(bridgeWithStoryboard.length - bridgeWithVariant.length, storyboard.length - 1);
  assert.ok(
    bridgeWithStoryboard.length - bridgeWithVariant.length < storyboardKiB * 1024,
    `the storyboard increment grew to ${bridgeWithStoryboard.length - bridgeWithVariant.length} B`,
  );
  const comparison = JSON.stringify(
    tools.filter((tool) => COMPARISON_TOOL_NAMES.includes(tool.name)),
  );
  assert.equal(bridgeWithAll.length - bridgeWithStoryboard.length, comparison.length - 1);
  assert.ok(
    bridgeWithAll.length - bridgeWithStoryboard.length < comparisonKiB * 1024,
    `the comparison increment grew to ${bridgeWithAll.length - bridgeWithStoryboard.length} B`,
  );
});
test('animator_analyze advertises motion and mesh triangle targets', () => {
  const analyze = tools.find((tool) => tool.name === 'animator_analyze');
  assert.ok(analyze !== undefined, 'tools.json is missing animator_analyze');
  assert.deepEqual(analyze.inputSchema.required, ['clip', 'skin', 'sample_count']);
  assert.deepEqual(analyze.inputSchema.properties.target, {
    default: 'motion',
    enum: ['motion', 'mesh'],
    type: 'string',
  });
  const thresholds = analyze.inputSchema.properties.thresholds;
  assert.equal(thresholds.additionalProperties, false);
  assert.deepEqual(thresholds.properties.min_area_ratio, { type: 'number' });
  assert.deepEqual(thresholds.properties.min_area_units2, { type: ['number', 'null'] });
  // The mesh target reuses the same read-only sample budget and mode switch;
  // the bounded issues page and the aggregated report mode are two closed
  // surfaces on one tool.
  assert.deepEqual(analyze.inputSchema.properties.mode.enum, [
    'summary',
    'full',
    'issues',
    'report',
  ]);
  assert.deepEqual(analyze.inputSchema.properties.limit, {
    maximum: 64,
    minimum: 1,
    type: 'integer',
  });
  const report = analyze.inputSchema.properties.report;
  assert.equal(report.type, 'object');
  assert.equal(report.additionalProperties, false);
  assert.deepEqual(Object.keys(report.properties), [
    'arc_corner_ratio',
    'balance',
    'collisions',
    'exceptions',
    'frame_rate',
    'mesh',
  ]);
  assert.deepEqual(report.properties.balance, { type: 'boolean' });
  assert.deepEqual(report.properties.collisions, { type: 'boolean' });
  assert.deepEqual(report.properties.mesh, { type: 'boolean' });
  assert.deepEqual(report.properties.frame_rate, { type: ['number', 'null'] });
  assert.deepEqual(report.properties.arc_corner_ratio, { type: ['number', 'null'] });
  assert.deepEqual(report.properties.exceptions, {
    items: { type: 'object' },
    type: 'array',
  });
  assert.equal(analyze.inputSchema.properties.sample_count.minimum, 3);
  assert.equal(analyze.inputSchema.properties.sample_count.maximum, 4096);
});

test('animator_native_preview is standalone-only, compact and bounded', () => {
  const native = tools.find((tool) => tool.name === 'animator_native_preview');
  assert.ok(native, 'tools.json is missing animator_native_preview');
  assert.deepEqual(native.inputSchema.required, ['project']);
  assert.deepEqual(native.inputSchema.anyOf, [{ required: ['times_s'] }, { required: ['frames'] }]);
  assert.deepEqual(Object.keys(native.inputSchema.properties), [
    'project',
    'clip',
    'skin',
    'times_s',
    'frames',
    'cell_width',
    'cell_height',
    'columns',
    'framing',
  ]);
  assert.equal(native.inputSchema.properties.cell_width.minimum, 64);
  assert.equal(native.inputSchema.properties.cell_width.maximum, 512);
  assert.equal(native.inputSchema.properties.columns.maximum, 6);
  assert.equal(native.inputSchema.properties.times_s.maxItems, 12);
  assert.equal(Object.hasOwn(native.inputSchema.properties, 'overlays'), false);
  assert.equal(Object.hasOwn(native.inputSchema.properties, '$defs'), false, 'the native tool must not grow the shared defs budget');
  assert.ok(
    !BRIDGE_ONLY_TOOL_NAMES.includes('animator_native_preview'),
    'the native preview is not a bridge tool',
  );
  assert.ok(
    STANDALONE_ONLY_TOOL_NAMES.includes('animator_native_preview'),
    'the native preview is standalone-only',
  );
});

test('animator_project is standalone-only and closed', () => {
  const project = tools.find((tool) => tool.name === 'animator_project');
  assert.ok(project, 'tools.json is missing animator_project');
  assert.deepEqual(PROJECT_TOOL_NAMES, ['animator_project']);
  assert.deepEqual(project.inputSchema.required, ['operation']);
  assert.deepEqual(project.inputSchema.properties.operation.enum, [
    'context',
    'open',
    'save',
  ]);
  assert.deepEqual(project.inputSchema.properties.format.enum, ['ron', 'json']);
  assert.equal(project.inputSchema.properties.path.maxLength, 1024);
  assert.equal(project.inputSchema.additionalProperties, false);
  assert.equal(BRIDGE_ONLY_TOOL_NAMES.includes('animator_project'), false);
  const call = async () => ({ content: [{ type: 'text', text: '{}' }] });
  assert.equal(
    createSession({ tools, call, bridge: true }).toolNames().includes('animator_project'),
    false,
    'a bridge session never advertises the filesystem project tool',
  );
});

test('animator_motion is standalone-only with a closed bounded schema', () => {
  const motion = tools.find((tool) => tool.name === 'animator_motion');
  assert.ok(motion, 'tools.json is missing animator_motion');
  assert.deepEqual(motion.inputSchema.required, ['operation']);
  assert.equal(motion.inputSchema.additionalProperties, false);
  assert.deepEqual(motion.inputSchema.properties.operation.enum, ['catalogue', 'preview', 'apply']);
  assert.deepEqual(Object.keys(motion.inputSchema.properties.controls.properties), [
    'clip',
    'name',
    'looping',
    'style',
    'amplitude',
    'bend',
    'travel',
    'timing',
    'phases',
  ]);
  assert.equal(Object.hasOwn(motion.inputSchema, '$defs'), false, 'the motion tool must not grow the shared defs budget');
  // Standalone only: the parametric layer needs the private store, so bridge
  // mode keeps forwarding `animator_generate` and never sees this name.
  assert.deepEqual(MOTION_TOOL_NAMES, ['animator_motion']);
  assert.ok(!BRIDGE_ONLY_TOOL_NAMES.includes('animator_motion'));
  assert.ok(!STANDALONE_ONLY_TOOL_NAMES.includes('animator_motion'), 'the motion tool keeps its own family');
});

test('session tool names follow the mode and reject the hidden bridge tools', async () => {
  const call = async () => ({ content: [{ type: 'text', text: '{}' }] });
  const standalone = createSession({ tools, call, bridge: false });
  assert.deepEqual(standalone.toolNames(), [...STANDALONE_TOOL_NAMES, ...TARGET_TOOL_NAMES, ...CHECKPOINT_TOOL_NAMES, ...REACH_TOOL_NAMES, ...VARIANT_TOOL_NAMES, ...STANDALONE_ONLY_TOOL_NAMES, ...MOTION_TOOL_NAMES, ...STORYBOARD_TOOL_NAMES, ...COMPARISON_TOOL_NAMES, ...PROJECT_TOOL_NAMES, ...SHARED_TOOL_NAMES]);
  const bridge = createSession({ tools, call, bridge: true });
  assert.deepEqual(bridge.toolNames(), [...STANDALONE_TOOL_NAMES, ...TARGET_TOOL_NAMES, ...CHECKPOINT_TOOL_NAMES, ...REACH_TOOL_NAMES, ...VARIANT_TOOL_NAMES, ...STORYBOARD_TOOL_NAMES, ...COMPARISON_TOOL_NAMES, ...BRIDGE_ONLY_TOOL_NAMES.slice(0, 3), ...SHARED_TOOL_NAMES, ...BRIDGE_ONLY_TOOL_NAMES.slice(3)]);

  for (const name of BRIDGE_ONLY_TOOL_NAMES) {
    const response = await standalone.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: { name, arguments: { times_s: [0] } },
      }),
    );
    const parsed = JSON.parse(response);
    assert.equal(parsed.error.code, -32602);
    assert.equal(parsed.error.message, `Unknown tool: ${name}`);
  }
});

test('content items keep the MCP tool result shape', async () => {
  const image = { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' };
  const session = createSession({
    tools,
    bridge: true,
    call: async () => ({
      content: [{ type: 'text', text: '{"ok":true}' }, image],
    }),
  });
  const parsed = JSON.parse(
    await session.handleLine(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'animator_preview', arguments: {} } }),
    ),
  );
  assert.deepEqual(Object.keys(parsed.result), ['content', 'isError']);
  assert.equal(parsed.result.isError, false);
  assert.deepEqual(parsed.result.content[1], image);
  for (const item of parsed.result.content) {
    const [field, kind] = KEYS[item.type];
    assert.equal(typeof item[field], kind);
  }
});

test('tools/list matches the previous server binary exactly', (t) => {
  if (binaryOrSkip(t) === null) return;
  const standalone = askBinary([initializeRequest(1), { jsonrpc: '2.0', id: 2, method: 'tools/list' }], process.env);
  assert.equal(standalone.length, 2);
  assert.deepEqual(standalone[0].result.serverInfo, { name: 'avengine-animator-mcp', version: '0.1.0' });
  assert.deepEqual(standalone[1].result.tools, tools.slice(0, STANDALONE_TOOL_NAMES.length));

  const bridge = askBinary([initializeRequest(1), { jsonrpc: '2.0', id: 2, method: 'tools/list' }], {
    ...process.env,
    AVENGINE_ANIMATOR_MCP_BRIDGE: '1',
    AVENGINE_ANIMATOR_MCP_BRIDGE_ORIGIN: 'http://127.0.0.1:5173',
    AVENGINE_ANIMATOR_MCP_BRIDGE_SECRET: bridgeSecret(),
  });
  assert.equal(bridge.length, 2);
  assert.deepEqual(bridge[1].result.tools, legacyTools);
});

test('protocol responses match the previous server binary for the same script', (t) => {
  if (binaryOrSkip(t) === null) return;
  // A malformed line is a raw string: the runtime's JSON parser words the
  // message differently, so only the code and `id: null` are compared for it.
  const malformed = '{not valid json';
  const script = [
    initializeRequest(1),
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'does/not/exist' },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'animator_missing', arguments: {} } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'animator_preview', arguments: {} } },
    { jsonrpc: '2.0', id: 7, method: 'initialize', params: [] },
  ];

  const mine = askNode([...script, malformed]);
  const theirs = askBinary([...script, malformed], process.env);

  // The notification is silent, so the replies are the requests plus the
  // malformed line, both servers in the same order. The `tools/list` reply is
  // compared through the legacy projection: the two additive names are this
  // server's own addition and have no counterpart in the previous binary.
  let reply = 0;
  for (const message of script) {
    if (typeof message === 'object' && !Object.hasOwn(message, 'id')) continue;
    const mineReply = mine[reply];
    let comparable = mineReply;
    if (message.method === 'tools/list') {
      // The script runs standalone, so the legacy projection is the previous
      // standalone surface: nine tools, no additive and no bridge-only names.
      const projected = mineReply.result.tools.filter(
        (tool) =>
          !TARGET_TOOL_NAMES.includes(tool.name) &&
          !CHECKPOINT_TOOL_NAMES.includes(tool.name) &&
          !REACH_TOOL_NAMES.includes(tool.name),
      );
      assert.deepEqual(
        projected,
        legacyTools.filter((tool) => !BRIDGE_ONLY_TOOL_NAMES.includes(tool.name)),
        'the legacy projection is not byte-equal',
      );
      assert.equal(
        projected.length +
          TARGET_TOOL_NAMES.length +
          CHECKPOINT_TOOL_NAMES.length +
          REACH_TOOL_NAMES.length +
          VARIANT_TOOL_NAMES.length +
          STANDALONE_ONLY_TOOL_NAMES.length +
          STORYBOARD_TOOL_NAMES.length +
          COMPARISON_TOOL_NAMES.length,
        mineReply.result.tools.length,
      );
      comparable = { ...mineReply, result: { ...mineReply.result, tools: projected } };
    }
    assert.deepEqual(comparable, theirs[reply], `reply ${reply + 1} differs`);
    reply += 1;
  }
  assert.equal(mine.length, reply + 1);
  assert.equal(theirs.length, reply + 1);
  for (const [label, message] of [
    ['node', mine.at(-1)],
    ['binary', theirs.at(-1)],
  ]) {
    assert.equal(message.jsonrpc, '2.0', label);
    assert.equal(message.id, null, label);
    assert.equal(message.error.code, -32700, label);
    assert.equal(typeof message.error.message, 'string', label);
  }
});
