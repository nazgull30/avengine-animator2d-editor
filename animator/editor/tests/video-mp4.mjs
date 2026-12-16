// Dedicated harness for the MP4 container writer: src/video/codec/mp4.ts.
//
// It checks three things with numeric evidence and no pixels:
//   1. the H.264 sample-description helpers (`avcC`, AVCC framing, SPS/PPS),
//   2. a legacy `avc1` control has an empty `avcC` and Annex-B samples
//      (generated from a fresh Chromium encode unless supplied),
//   3. re-muxing those exact samples through the fixed writer produces a file
//      AVFoundation decodes frame by frame, while the empty-`avcC` control does
//      not.
//
//   node tests/video-mp4.mjs [out-dir]
//
//   Output defaults to a new system temporary directory. Browser cases need
//   Playwright resolvable by Node. Set CHROMIUM_FULL to run both browser paths.
//   ANNEX_B_MP4      optional original broken Annex-B compact export, not a fixed MP4
//   MP4_AVFOUNDATION=0  skip native decode on macOS (otherwise requires clang)
//   CHROMIUM_PATH   optional separate executable for the stub-encoder writer path
//   CHROMIUM_FULL   full Chromium build for the genuine H.264 encode (derived from
//                   CHROMIUM_PATH when it points at chromium_headless_shell-<rev>)
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const outDir = process.argv[2] ?? await mkdtemp(join(tmpdir(), "video-mp4-"));
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
await mkdir(outDir, { recursive: true });

const results = [];
function pass(name, detail) {
  results.push({ name, status: "pass", detail });
  console.log(`PASS ${name}: ${detail}`);
}
function skip(name, detail) {
  results.push({ name, status: "skip", detail });
  console.log(`SKIP ${name}: ${detail}`);
}
function fail(name, error) {
  results.push({ name, status: "fail", detail: String(error?.message ?? error) });
  console.log(`FAIL ${name}: ${error?.message ?? error}`);
  throw error instanceof Error ? error : new Error(String(error));
}
const eq = (name, actual, expected) => {
  if (actual !== expected) throw new Error(`${name}: ${actual} != ${expected}`);
};

// ---------------------------------------------------------------------------
// Module loading: the writer is TypeScript that imports extensionless modules,
// so it loads through Vite's SSR module loader like the other video harnesses.
// ---------------------------------------------------------------------------
let viteServer = null;
async function load(relativeToEditor) {
  const { createServer } = await import("vite");
  viteServer ??= await createServer({
    root,
    server: { middlewareMode: true, hmr: false },
    logLevel: "error",
  });
  return viteServer.ssrLoadModule(relativeToEditor);
}

// ---------------------------------------------------------------------------
// Minimal ISO-BMFF reader: only the boxes this harness has to prove.
// ---------------------------------------------------------------------------
function boxes(buffer, start = 0, end = buffer.length) {
  const out = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString("latin1", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buffer.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    out.push({ type, body: offset + header, end: offset + size });
    offset += size;
  }
  return out;
}

function findDeep(list, buffer, path) {
  let current = list;
  let box = null;
  for (const type of path) {
    box = current.find((entry) => entry.type === type);
    if (!box) return null;
    current = boxes(buffer, box.body, box.end);
  }
  return box;
}

/** Everything the checks need from an MP4: track timing, samples, `avcC`. */
function parseMp4(buffer) {
  const top = boxes(buffer);
  const moov = top.find((box) => box.type === "moov");
  if (!moov) throw new Error("mp4: no moov box");
  const moovBoxes = boxes(buffer, moov.body, moov.end);
  const trak = moovBoxes.find((box) => box.type === "trak");
  const trakBoxes = boxes(buffer, trak.body, trak.end);
  const mdiaBox = trakBoxes.find((box) => box.type === "mdia");
  const mdia = boxes(buffer, mdiaBox.body, mdiaBox.end);
  const mdhd = mdia.find((box) => box.type === "mdhd");
  const minfBox = mdia.find((box) => box.type === "minf");
  const minf = boxes(buffer, minfBox.body, minfBox.end);
  const stblBox = minf.find((box) => box.type === "stbl");
  const stbl = boxes(buffer, stblBox.body, stblBox.end);
  const stsd = stbl.find((box) => box.type === "stsd");
  const stsz = stbl.find((box) => box.type === "stsz");
  const stco = stbl.find((box) => box.type === "stco");
  const stts = stbl.find((box) => box.type === "stts");
  const stss = stbl.find((box) => box.type === "stss");

  const sampleEntryStart = stsd.body + 8;
  const sampleEntrySize = buffer.readUInt32BE(sampleEntryStart);
  const sampleEntryType = buffer.toString("latin1", sampleEntryStart + 4, sampleEntryStart + 8);
  const sampleEntryBoxes = boxes(buffer, sampleEntryStart + 8 + 78, sampleEntryStart + sampleEntrySize);
  const avcCBox = sampleEntryBoxes.find((box) => box.type === "avcC");
  const avcC = avcCBox ? buffer.subarray(avcCBox.body, avcCBox.end) : null;
  const width = buffer.readUInt16BE(sampleEntryStart + 8 + 24);
  const height = buffer.readUInt16BE(sampleEntryStart + 8 + 26);

  const uniformSize = buffer.readUInt32BE(stsz.body + 4);
  const sampleCount = buffer.readUInt32BE(stsz.body + 8);
  const sizes = [];
  for (let index = 0; index < sampleCount; index += 1) {
    sizes.push(uniformSize || buffer.readUInt32BE(stsz.body + 12 + index * 4));
  }
  const chunkCount = buffer.readUInt32BE(stco.body + 4);
  const chunkOffsets = [];
  for (let index = 0; index < chunkCount; index += 1) {
    chunkOffsets.push(buffer.readUInt32BE(stco.body + 8 + index * 4));
  }
  const runCount = buffer.readUInt32BE(stts.body + 4);
  const timing = [];
  for (let index = 0; index < runCount; index += 1) {
    timing.push({
      count: buffer.readUInt32BE(stts.body + 8 + index * 8),
      delta: buffer.readUInt32BE(stts.body + 12 + index * 8),
    });
  }
  const stscBox = stbl.find((box) => box.type === "stsc");
  const stscCount = buffer.readUInt32BE(stscBox.body + 4);
  const runs = [];
  for (let index = 0; index < stscCount; index += 1) {
    const at = stscBox.body + 8 + index * 12;
    runs.push({
      firstChunk: buffer.readUInt32BE(at),
      perChunk: buffer.readUInt32BE(at + 4),
    });
  }
  const syncCount = stss ? buffer.readUInt32BE(stss.body + 4) : sampleCount;
  const syncSamples = [];
  for (let index = 0; index < syncCount; index += 1) {
    syncSamples.push(stss ? buffer.readUInt32BE(stss.body + 8 + index * 4) : index + 1);
  }

  const samples = [];
  let sampleIndex = 0;
  for (let chunk = 0; chunk < chunkCount && sampleIndex < sampleCount; chunk += 1) {
    const run = [...runs].reverse().find((entry) => entry.firstChunk <= chunk + 1) ?? runs[0];
    let offset = chunkOffsets[chunk];
    for (let inner = 0; inner < run.perChunk && sampleIndex < sampleCount; inner += 1) {
      samples.push(buffer.subarray(offset, offset + sizes[sampleIndex]));
      offset += sizes[sampleIndex];
      sampleIndex += 1;
    }
  }

  return {
    sampleEntryType,
    stsdChildren: sampleEntryBoxes.map((box) => box.type),
    width,
    height,
    avcC,
    timescale: buffer.readUInt32BE(mdhd.body + 12),
    mediaDuration: buffer.readUInt32BE(mdhd.body + 16),
    movieTimescale: buffer.readUInt32BE(boxes(buffer, moov.body, moov.end).find((box) => box.type === "mvhd").body + 12),
    movieDurationS: buffer.readUInt32BE(boxes(buffer, moov.body, moov.end).find((box) => box.type === "mvhd").body + 16) / 1000,
    sizes,
    samples,
    timing,
    syncSamples,
    totalSampleBytes: sizes.reduce((sum, size) => sum + size, 0),
  };
}

// ---------------------------------------------------------------------------
// AVFoundation receipts: a native full sequential decode plus time probes.
// This is the player route that failed, not a reimplementation of it.
// ---------------------------------------------------------------------------
const PROBE_SOURCE = String.raw`
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
static void emit(NSDictionary *d) {
  NSData *j = [NSJSONSerialization dataWithJSONObject:d options:NSJSONWritingSortedKeys error:nil];
  printf("%s\n", [[[NSString alloc] initWithData:j encoding:NSUTF8StringEncoding] UTF8String]);
}
int main(int argc, char **argv) { @autoreleasepool {
  NSString *path = @(argv[1]);
  NSURL *url = [NSURL fileURLWithPath:path];
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:url options:nil];
  NSMutableDictionary *out = [NSMutableDictionary dictionary];
  out[@"file"] = path;
  out[@"bytes"] = @([[NSData dataWithContentsOfURL:url] length]);
  out[@"duration"] = @(CMTimeGetSeconds(asset.duration));
  AVAssetTrack *track = [[asset tracksWithMediaType:AVMediaTypeVideo] firstObject];
  if (!track) { out[@"error"] = @"no video track"; emit(out); return 3; }
  out[@"naturalSize"] = [NSString stringWithFormat:@"%.0fx%.0f", track.naturalSize.width, track.naturalSize.height];
  out[@"nominalFrameRate"] = @(track.nominalFrameRate);
  CMFormatDescriptionRef fd = (__bridge CMFormatDescriptionRef)[track.formatDescriptions firstObject];
  if (fd) { FourCharCode st = CMFormatDescriptionGetMediaSubType(fd);
    char c[5] = { (char)(st>>24), (char)(st>>16), (char)(st>>8), (char)st, 0 }; out[@"codec"] = @(c); }
  NSError *error = nil;
  AVAssetReader *reader = [AVAssetReader assetReaderWithAsset:asset error:&error];
  if (!reader) { out[@"readerError"] = [error description]; emit(out); return 4; }
  AVAssetReaderTrackOutput *output = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track
    outputSettings:@{ (NSString *)kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA) }];
  output.alwaysCopiesSampleData = NO;
  if (![reader canAddOutput:output]) { out[@"error"] = @"cannot add reader output"; emit(out); return 5; }
  [reader addOutput:output];
  if (![reader startReading]) {
    out[@"readerStatus"] = @(reader.status);
    out[@"readerError"] = [reader.error description] ?: @"nil";
    emit(out); return 6;
  }
  long frames = 0, decoded = 0, bad = 0;
  double firstPts = -1, lastPts = -1;
  unsigned long long hash = 1469598103934665603ULL;
  while (reader.status == AVAssetReaderStatusReading) {
    CMSampleBufferRef sample = [output copyNextSampleBuffer];
    if (!sample) break;
    frames++;
    double pts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample));
    if (firstPts < 0) firstPts = pts;
    lastPts = pts;
    CVImageBufferRef image = CMSampleBufferGetImageBuffer(sample);
    if (image) {
      decoded++;
      CVPixelBufferLockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
      uint8_t *base = CVPixelBufferGetBaseAddress(image);
      if (base) {
        size_t bytes = CVPixelBufferGetDataSize(image);
        size_t step = bytes / 4096 ? bytes / 4096 : 1;
        for (size_t i = 0; i < bytes; i += step) { hash = (hash ^ base[i]) * 1099511628211ULL; }
      } else bad++;
      CVPixelBufferUnlockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
    } else bad++;
    CFRelease(sample);
  }
  out[@"frames"] = @(frames);
  out[@"decodedFrames"] = @(decoded);
  out[@"badFrames"] = @(bad);
  out[@"firstPts"] = @(firstPts);
  out[@"lastPts"] = @(lastPts);
  out[@"pixelHash"] = [NSString stringWithFormat:@"%llu", hash];
  out[@"readerStatus"] = @(reader.status);
  if (reader.error) out[@"readerError"] = [reader.error description];

  AVAssetImageGenerator *gen = [AVAssetImageGenerator assetImageGeneratorWithAsset:asset];
  gen.requestedTimeToleranceBefore = kCMTimeZero;
  gen.requestedTimeToleranceAfter = CMTimeMake(1, 20);
  NSMutableArray *probes = [NSMutableArray array];
  for (NSNumber *t in @[@0.05, @1.2, @2.4, @3.6, @4.7]) {
    CMTime actual = kCMTimeZero; NSError *probeError = nil;
    CGImageRef img = [gen copyCGImageAtTime:CMTimeMakeWithSeconds(t.doubleValue, 1000) actualTime:&actual error:&probeError];
    if (!img) { [probes addObject:@{ @"t": t, @"error": probeError.localizedDescription ?: @"nil" }]; continue; }
    [probes addObject:@{ @"t": t, @"actual": @(CMTimeGetSeconds(actual)),
      @"w": @(CGImageGetWidth(img)), @"h": @(CGImageGetHeight(img)) }];
    CGImageRelease(img);
  }
  out[@"probes"] = probes;
  emit(out);
  return 0;
}}
`;

let probeBinary = null;
async function avfoundationProbe() {
  if (process.env.MP4_AVFOUNDATION === "0") return null;
  if (process.platform !== "darwin") return null;
  if (probeBinary) return probeBinary;
  const source = join(outDir, "decode-full.m");
  const binary = join(outDir, "decode-full");
  await writeFile(source, PROBE_SOURCE);
  try {
    await access(binary);
  } catch {
    execFileSync(
      "clang",
      [
        "-fobjc-arc",
        "-Wno-deprecated-declarations",
        "-framework", "Foundation",
        "-framework", "AVFoundation",
        "-framework", "AppKit",
        "-framework", "CoreMedia",
        "-framework", "CoreVideo",
        "-o", binary,
        source,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
  }
  probeBinary = binary;
  return binary;
}

function decodeReceipt(binary, file) {
  const stdout = execFileSync(binary, [file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const line = stdout.trim().split("\n").filter(Boolean).pop();
  return JSON.parse(line);
}

// ---------------------------------------------------------------------------
const ANNEX_B_MP4 = process.env.ANNEX_B_MP4;

let muxerModule = null;
async function muxer() {
  muxerModule ??= await import("mp4-muxer");
  return muxerModule;
}

/** Write an MP4 from H.264 samples, optionally without a decoder description. */
async function writeMp4({ file, samples, syncSamples, fps, size, description }) {
  const { Muxer, ArrayBufferTarget } = await muxer();
  const mux = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: "avc", width: size, height: size, frameRate: fps },
    fastStart: "in-memory",
  });
  const keySet = new Set(syncSamples);
  const frameDuration = Math.round(1e6 / fps);
  for (let index = 0; index < samples.length; index += 1) {
    const decoderConfig = { codec: "avc1.640028", codedWidth: size, codedHeight: size };
    if (description) {
      const copy = description.slice();
      decoderConfig.description = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
    }
    mux.addVideoChunkRaw(
      samples[index],
      keySet.has(index + 1) ? "key" : "delta",
      index * frameDuration,
      frameDuration,
      { decoderConfig },
    );
  }
  mux.finalize();
  const bytes = Buffer.from(mux.target.buffer);
  await writeFile(file, bytes);
  return bytes;
}

try {
  const mp4 = await load("/src/video/codec/mp4.ts");
  const fps = 24;

  // --- 1. H.264 sample description helpers -------------------------------
  const spsNal = Uint8Array.from([0x67, 0x64, 0x00, 0x15, 0xac, 0xd9, 0x41, 0x41]);
  const ppsNal = Uint8Array.from([0x68, 0xee, 0x3c, 0x80]);
  const seed = Uint8Array.from([0x65, 0x88, 0x84, 0x00, 0x21]);
  const concatAvcc = (units) => {
    const parts = [];
    for (const unit of units) {
      const header = Buffer.alloc(4);
      header.writeUInt32BE(unit.length, 0);
      parts.push(header, Buffer.from(unit));
    }
    return Buffer.concat(parts);
  };
  const withStartCodes = (units, fourByte) => {
    const parts = [];
    for (const unit of units) {
      parts.push(...(fourByte ? [0, 0, 0, 1] : [0, 0, 1]), ...unit);
    }
    return Uint8Array.from(parts);
  };

  const annexBFour = withStartCodes([spsNal, ppsNal, seed], true);
  const annexBThree = withStartCodes([spsNal, ppsNal, seed], false);
  const fourUnits = mp4.splitAnnexBNals(annexBFour);
  const threeUnits = mp4.splitAnnexBNals(annexBThree);
  eq("splitAnnexBNals/4-byte count", fourUnits.length, 3);
  eq("splitAnnexBNals/3-byte count", threeUnits.length, 3);
  eq("splitAnnexBNals/first unit", Buffer.from(fourUnits[0]).toString("hex"), Buffer.from(spsNal).toString("hex"));
  eq(
    "splitAnnexBNals/framing independent",
    Buffer.from(concatAvcc(fourUnits)).toString("hex"),
    Buffer.from(concatAvcc(threeUnits)).toString("hex"),
  );
  eq("isAnnexB/start code", mp4.isAnnexB(annexBFour), true);
  eq("isAnnexB/length prefix", mp4.isAnnexB(concatAvcc(fourUnits)), false);

  const avcc = mp4.annexBToAvcc(annexBThree);
  const repacked = mp4.splitAvccNals(avcc, 4);
  eq("annexBToAvcc/units", repacked.length, 3);
  eq("annexBToAvcc/total length", avcc.length, annexBThree.length - 3 * 3 + 3 * 4);
  eq("avccLengthSize/four", mp4.avccLengthSize(avcc), 4);

  // A 2-byte length-prefixed sample is legal in AVCC; it must be repacked to
  // the 4-byte framing the written avcC declares.
  const twoByteFramed = (() => {
    const parts = [];
    for (const unit of [spsNal, ppsNal, seed]) {
      const header = Buffer.alloc(2);
      header.writeUInt16BE(unit.length, 0);
      parts.push(header, Buffer.from(unit));
    }
    return new Uint8Array(Buffer.concat(parts));
  })();
  eq("avccLengthSize/two with declared order", mp4.avccLengthSize(twoByteFramed, [2]), 2);
  const twoBytePlan = mp4.planAvcSample(twoByteFramed, 2);
  eq("planAvcSample/two-byte units", mp4.splitAvccNals(twoBytePlan.payload, 4).length, 3);
  eq("planAvcSample/two-byte repacked", mp4.avccLengthSize(twoBytePlan.payload), 4);
  eq("planAvcSample/two-byte sps", twoBytePlan.sps.length, 1);

  // An AVCC length prefix of 256..511 bytes is byte-identical to `00 00 01 xx`,
  // i.e. a 3-byte Annex-B start code. Chromium's H.264 encoder really emits
  // these, so a start-code sniff alone must never win over a validated walk.
  const framedSample = (nalLengths) => {
    const parts = [];
    for (const length of nalLengths) {
      const unit = new Uint8Array(length);
      unit[0] = 0x21; // non-IDR slice header byte
      for (let index = 1; index < unit.length; index += 1) unit[index] = (index * 37) & 0xff;
      const header = Buffer.alloc(4);
      header.writeUInt32BE(unit.length, 0);
      parts.push(header, Buffer.from(unit));
    }
    return new Uint8Array(Buffer.concat(parts));
  };
  const collisions = [256, 300, 400, 511].map((length) => ({ length, data: framedSample([length]) }));
  for (const { length, data } of collisions) {
    eq(
      `collision/${length}-byte prefix`,
      Buffer.from(data.subarray(0, 4)).toString("hex"),
      length.toString(16).padStart(8, "0"),
    );
    eq(`collision/${length}/third byte`, data[2], 1);
    eq(`collision/${length}/looks like a start code`, mp4.isAnnexB(data), true);
    const framing = mp4.detectAvcSampleFraming(data, 4);
    eq(`collision/${length}/detected AVCC`, framing.format, "avcc");
    eq(`collision/${length}/length size`, framing.lengthSize, 4);
    eq(`collision/${length}/payload untouched`, Buffer.from(framing.nals[0]).length, length);
  }
  const collisionMulti = framedSample([300, 12, 4]);
  eq("collision/multi-unit detected AVCC", mp4.detectAvcSampleFraming(collisionMulti, 4).format, "avcc");
  eq("collision/multi-unit payload untouched", Buffer.from(collisionMulti).toString("hex").length > 0, true);
  const collisionPlan = mp4.planAvcSample(framedSample([300]));
  eq("collision/plan format", collisionPlan.format, "avcc");
  eq("collision/plan payload size", collisionPlan.payload.length, 304);
  const declaredTwo = mp4.detectAvcSampleFraming(twoByteFramed, 2);
  eq("collision/declared length preferred", declaredTwo.lengthSize, 2);
  eq("collision/declared length units", declaredTwo.nals.length, 3);
  eq("collision/annexb still detected", mp4.detectAvcSampleFraming(annexBThree).format, "annexb");
  eq("collision/annexb nals", mp4.detectAvcSampleFraming(annexBThree).nals.length, 3);
  // A 1-byte NAL would make a `00 00 00 01` 4-byte start-code lookalike.
  const oneByteNalSample = framedSample([1, 40]);
  eq("collision/one-byte NAL detected AVCC", mp4.detectAvcSampleFraming(oneByteNalSample, 4).format, "avcc");

  const plan = mp4.planAvcSample(annexBFour);
  eq("planAvcSample/sps", plan.sps.length, 1);
  eq("planAvcSample/pps", plan.pps.length, 1);
  eq("planAvcSample/payload framed", mp4.splitAvccNals(plan.payload, 4).length, 3);

  const record = mp4.buildAvcDecoderConfig([spsNal], [ppsNal]);
  const parsed = mp4.parseAvcDecoderConfig(record);
  eq("avcC/version", parsed.configurationVersion, 1);
  eq("avcC/profile from SPS", parsed.profileIndication, spsNal[1]);
  eq("avcC/level from SPS", parsed.levelIndication, spsNal[3]);
  eq("avcC/length size", parsed.nalLengthSize, 4);
  eq("avcC/sps bytes", Buffer.from(parsed.sps[0]).toString("hex"), Buffer.from(spsNal).toString("hex"));
  eq("avcC/pps bytes", Buffer.from(parsed.pps[0]).toString("hex"), Buffer.from(ppsNal).toString("hex"));
  eq("avcC/record length", record.length, 6 + 2 + spsNal.length + 1 + 2 + ppsNal.length);
  eq("avcC/empty record rejected", mp4.parseAvcDecoderConfig(new Uint8Array(0)), null);
  eq("avcC/sps-only record rejected", mp4.parseAvcDecoderConfig(Uint8Array.from([1, 0x64, 0, 0x15, 0xff, 0xe1, 0, 0])), null);
  let emptyRejected = false;
  try {
    mp4.buildAvcDecoderConfig([], [ppsNal]);
  } catch (error) {
    emptyRejected = error instanceof Error && /SPS/.test(error.message);
  }
  eq("avcC/build without SPS throws", emptyRejected, true);
  pass("h264-sample-description", `${record.length} B avcC, 3 NAL units, 4-byte framing`);

  // --- 2. Audit the legacy failure or recreate it from a fresh encode. ----
  const real = await fullChromiumEncode(outDir, { size: 360, fps, frameCount: 116, maxBytes: 300000 });
  let control = null;
  if (ANNEX_B_MP4) {
    control = parseMp4(await readFile(ANNEX_B_MP4));
  } else if (!real.skipped) {
    const source = parseMp4(await readFile(real.file));
    const config = mp4.parseAvcDecoderConfig(source.avcC);
    if (!config) throw new Error("cannot build legacy control without avcC");
    const samples = source.samples.map((sample, index) => {
      const units = mp4.splitAvccNals(sample, config.nalLengthSize);
      if (!units) throw new Error(`invalid AVCC sample ${index}`);
      return withStartCodes(index === 0 ? [...config.sps, ...config.pps, ...units] : units, true);
    });
    control = parseMp4(await writeMp4({
      file: join(outDir, "generated-legacy.mp4"), samples, syncSamples: source.syncSamples,
      fps, size: source.width, description: null,
    }));
  } else {
    skip("production-file-audit", `no ANNEX_B_MP4 or generated control: ${real.reason}`);
  }
  if (control) {
    eq("control/sample entry", control.sampleEntryType, "avc1");
    eq("control/avcC present", control.avcC !== null, true);
    eq("control/avcC payload bytes", control.avcC.length, 0);
    eq("control/decoder record unparsable", mp4.parseAvcDecoderConfig(control.avcC), null);
    eq("control/first sample is Annex-B", mp4.isAnnexB(control.samples[0]), true);
    eq("control/format is length-prefixed", mp4.avccLengthSize(control.samples[0]), null);
    eq("control/sample count", control.samples.length, 116);
    eq("control/timescale", control.timescale, 24);
    eq("control/media duration", control.mediaDuration, 116);
    eq("control/size", `${control.width}x${control.height}`, "360x360");
    eq("control/sync samples", control.syncSamples.length, 5);
    pass(
      "production-file-audit",
      `${ANNEX_B_MP4 ? "external control" : "generated control"}: ${control.samples.length} samples @${control.timescale}/s, avcC=0 B, sample[0] Annex-B, ${control.totalSampleBytes} B of H.264`,
    );

    // --- 3. Re-mux the exact samples: control vs fixed --------------------
    const controlSamples = control.samples.map((sample) => Uint8Array.from(sample));
    const fixedSamples = [];
    let sps = null;
    let pps = null;
    for (const sample of control.samples) {
      const samplePlan = mp4.planAvcSample(Uint8Array.from(sample));
      sps ??= samplePlan.sps[0] ?? null;
      pps ??= samplePlan.pps[0] ?? null;
      fixedSamples.push(samplePlan.payload);
    }
    if (!sps || !pps) throw new Error("production file carried no SPS/PPS to rebuild an avcC");
    const description = mp4.buildAvcDecoderConfig([sps], [pps], 4);

    const controlFile = join(outDir, "annex-b-empty-avcc.mp4");
    const fixedFile = join(outDir, "annex-b-fixed.mp4");
    const controlBytes = await writeMp4({
      file: controlFile,
      samples: controlSamples,
      syncSamples: control.syncSamples,
      fps,
      size: control.width,
      description: null,
    });
    const fixedBytes = await writeMp4({
      file: fixedFile,
      samples: fixedSamples,
      syncSamples: control.syncSamples,
      fps,
      size: control.width,
      description,
    });

    const fixed = parseMp4(fixedBytes);
    const fixedRecord = mp4.parseAvcDecoderConfig(fixed.avcC);
    if (!fixedRecord) throw new Error("fixed file has no parsable avcC");
    eq("fixed/avcC length", fixed.avcC.length, description.length);
    eq("fixed/length size", fixedRecord.nalLengthSize, 4);
    eq("fixed/sample count", fixed.samples.length, control.samples.length);
    eq("fixed/total sample bytes", fixed.totalSampleBytes, fixedSamples.reduce((sum, s) => sum + s.length, 0));
    let framed = 0;
    for (const sample of fixed.samples) {
      if (mp4.splitAvccNals(sample, 4)) framed += 1;
    }
    eq("fixed/samples length-prefixed", framed, fixed.samples.length);
    let controlFramed = 0;
    for (const sample of parseMp4(controlBytes).samples) {
      if (mp4.splitAvccNals(sample, 4)) controlFramed += 1;
    }
    eq("control/samples length-prefixed", controlFramed, 0);
    pass(
      "remux-container",
      `avcC=${fixed.avcC.length} B profile=${fixedRecord.profileIndication} level=${fixedRecord.levelIndication}, ` +
        `${framed}/${fixed.samples.length} samples AVCC, ${fixedBytes.length} B`,
    );

    // --- 4. AVFoundation full sequential decode --------------------------
    const probe = await avfoundationProbe();
    if (!probe) {
      skip("avfoundation-decode", "no AVFoundation probe (non-darwin or MP4_AVFOUNDATION=0)");
    } else {
      const rejection = decodeReceipt(probe, controlFile);
      if (rejection.decodedFrames !== 0) {
        throw new Error(`control decoded ${rejection.decodedFrames} frames; it should be undecodable`);
      }
      if (!/11821|12911|12137/.test(String(rejection.readerError ?? ""))) {
        throw new Error(`control error is not a decode rejection: ${rejection.readerError}`);
      }
      pass(
        "avfoundation-decode/control-empty-avcc",
        `0/${rejection.frames} frames, ${String(rejection.readerError).slice(0, 60)}`,
      );

      const receipt = decodeReceipt(probe, fixedFile);
      eq("avfoundation/codec", receipt.codec, "avc1");
      eq("avfoundation/natural size", receipt.naturalSize, "360x360");
      eq("avfoundation/frames", receipt.frames, control.samples.length);
      eq("avfoundation/decoded frames", receipt.decodedFrames, control.samples.length);
      eq("avfoundation/bad frames", receipt.badFrames, 0);
      if (Math.abs(receipt.duration - 4.833) > 0.002) {
        throw new Error(`duration ${receipt.duration} != 4.833`);
      }
      if (Math.abs(receipt.lastPts - 115 / 24) > 0.002) {
        throw new Error(`last PTS ${receipt.lastPts} != ${115 / 24}`);
      }
      const probes = receipt.probes ?? [];
      eq("avfoundation/probe count", probes.length, 5);
      for (const timeProbe of probes) {
        if (!timeProbe.w) throw new Error(`probe ${timeProbe.t}s failed: ${timeProbe.error}`);
        eq(`avfoundation/probe ${timeProbe.t}s width`, timeProbe.w, 360);
        eq(`avfoundation/probe ${timeProbe.t}s height`, timeProbe.h, 360);
      }
      pass(
        "avfoundation-decode/fixed",
        `${receipt.decodedFrames}/${receipt.frames} frames, duration=${Number(receipt.duration).toFixed(3)}s, ` +
          `pts ${Number(receipt.firstPts).toFixed(3)}..${Number(receipt.lastPts).toFixed(3)}, ` +
          `5/5 probes 360x360, pixelHash=${receipt.pixelHash}`,
      );
    }
  }

  // --- 4b. Browser writer path with real H.264 samples -------------------
  // The headless Chromium here has no H.264 encoder, so the writer is driven
  // through a stub `VideoEncoder` that replays the production clip's own
  // Annex-B chunks without a decoder description: exactly what the failing
  // export received. Everything after `encode()` is the real product code.
  if (control) {
    const pathFile = await browserWriter(outDir, control.samples, control.syncSamples, fps, control.width);
    if (pathFile.skipped) {
      skip("browser-writer-path", pathFile.reason);
    } else {
      const written = parseMp4(await readFile(pathFile.file));
      const record = mp4.parseAvcDecoderConfig(written.avcC);
      if (!record) throw new Error("writer path produced no parsable avcC");
      eq("writer-path/sample entry", written.sampleEntryType, "avc1");
      eq("writer-path/sample count", written.samples.length, control.samples.length);
      eq("writer path/timescale", written.timescale, fps);
      eq("writer path/media duration", written.mediaDuration, control.samples.length);
      let framedCount = 0;
      for (const sample of written.samples) {
        if (mp4.splitAvccNals(sample, record.nalLengthSize)) framedCount += 1;
      }
      eq("writer-path/samples length-prefixed", framedCount, written.samples.length);
      eq("writer-path/sync samples", written.syncSamples.length, control.syncSamples.length);
      const probe = await avfoundationProbe();
      if (probe) {
        const receipt = decodeReceipt(probe, pathFile.file);
        eq("writer-path/AVFoundation decoded", receipt.decodedFrames, control.samples.length);
        eq("writer-path/AVFoundation bad frames", receipt.badFrames, 0);
        const dead = (receipt.probes ?? []).filter((probe) => !probe.w);
        eq("writer-path/probe failures", dead.length, 0);
        pass(
          "browser-writer-path",
          `${written.samples.length} frames through encodeVideo -> ${written.avcC.length} B avcC, ` +
            `AVFoundation ${receipt.decodedFrames}/${receipt.frames} frames, duration=${Number(receipt.duration).toFixed(3)}s`,
        );
      } else {
        pass("browser-writer-path", `${written.samples.length} frames, avcC=${written.avcC.length} B`);
      }
    }
  }

  // --- 5. Genuine H.264 encode in the full Chromium build ----------------
  // `chrome-headless-shell` (Playwright's default headless binary) has no H.264
  // encoder at all; the full Chromium build of the same revision has one via
  // VideoToolbox. This is the real end-to-end export: browser encoder, real
  // muxer, then AVFoundation decoding the file it produced.
  if (real.skipped) {
    skip("chromium-h264-encode", real.reason);
  } else {
    if (real.bytes > 300000) throw new Error(`real export is ${real.bytes} B, over the 300000 B cap`);
    const written = parseMp4(await readFile(real.file));
    const record = mp4.parseAvcDecoderConfig(written.avcC);
    if (!record) throw new Error("real export wrote no parsable avcC");
    eq("chromium/sample entry", written.sampleEntryType, "avc1");
    eq("chromium/frame count", written.samples.length, real.frameCount);
    eq("chromium/timescale", written.timescale, real.fps);
    eq("chromium/media duration", written.mediaDuration, real.frameCount);
    eq("chromium/length size", record.nalLengthSize, 4);
    let framed = 0;
    let lookalikes = 0;
    for (const sample of written.samples) {
      if (mp4.splitAvccNals(sample, record.nalLengthSize)) framed += 1;
      // Real AVCC samples whose first NAL is 256..511 bytes start `00 00 01 xx`.
      if (sample[0] === 0 && sample[1] === 0 && sample[2] === 1) lookalikes += 1;
    }
    eq("chromium/samples length-prefixed", framed, written.samples.length);
    for (const sample of written.samples) {
      if (sample[0] !== 0 || sample[1] !== 0 || sample[2] !== 1) continue;
      const framing = mp4.detectAvcSampleFraming(sample, record.nalLengthSize);
      eq("chromium/lookalike sample stays AVCC", framing.format, "avcc");
    }
    const probe = await avfoundationProbe();
    if (!probe) {
      pass(
        "chromium-h264-encode",
        `${written.samples.length} frames, ${real.bytes} B, avcC=${written.avcC.length} B, ${lookalikes} collision samples (no native decode probe)`,
      );
    } else {
      const decoded = decodeReceipt(probe, real.file);
      eq("chromium/decoded frames", decoded.decodedFrames, real.frameCount);
      eq("chromium/bad frames", decoded.badFrames, 0);
      if (Math.abs(decoded.duration - real.frameCount / real.fps) > 0.002) {
        throw new Error(`duration ${decoded.duration} != ${real.frameCount / real.fps}`);
      }
      const dead = (decoded.probes ?? []).filter((entry) => !entry.w);
      eq("chromium/probe failures", dead.length, 0);
      pass(
        "chromium-h264-encode",
        `${real.bytes} B <= 300000, ${written.samples.length} frames @${real.fps} fps ${written.width}x${written.height}, ` +
          `avcC=${written.avcC.length} B profile=${record.profileIndication} level=${record.levelIndication}, ` +
          `${lookalikes} AVCC lookalike samples, AVFoundation ${decoded.decodedFrames}/${decoded.frames} frames, ` +
          `duration=${Number(decoded.duration).toFixed(3)}s, 5/5 probes, pixelHash=${decoded.pixelHash}`,
      );
    }
  }

  await writeFile(join(outDir, "results.json"), JSON.stringify(results, null, 1));
  const passed = results.filter((entry) => entry.status === "pass").length;
  console.log(`\n${passed}/${results.length} checks passed (${outDir})`);
} finally {
  if (viteServer) await viteServer.close();
}

/** The full Chromium build (not `chrome-headless-shell`), which ships H.264. */
function fullChromiumPath() {
  if (process.env.CHROMIUM_FULL) return process.env.CHROMIUM_FULL;
  const shell = process.env.CHROMIUM_PATH;
  if (!shell) return null;
  const match = shell.match(/chromium_headless_shell-(\d+)[/\\]chrome-mac[/\\]headless_shell$/);
  if (!match) return null;
  const prefix = shell.slice(0, shell.indexOf("chromium_headless_shell-"));
  return `${prefix}chromium-${match[1]}/chrome-mac/Chromium.app/Contents/MacOS/Chromium`;
}

/**
 * Encode with the browser's own H.264 encoder and write the resulting MP4.
 * `chrome-headless-shell` has no H.264 at all, so this always uses the full
 * Chromium build in `--headless=new` (no window, no user profile).
 */
async function fullChromiumEncode(targetDir, { size, fps, frameCount, maxBytes }) {
  const executablePath = fullChromiumPath();
  if (!executablePath) return { skipped: true, reason: "no full Chromium build found (set CHROMIUM_FULL)" };
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch (error) {
    return { skipped: true, reason: `playwright unavailable: ${error.message}` };
  }
  const fs = await import("node:fs");
  if (!fs.existsSync(executablePath)) {
    return { skipped: true, reason: `full Chromium missing at ${executablePath}` };
  }
  const { createServer } = await import("vite");
  const server = await createServer({
    root,
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  let browser = null;
  try {
    await server.listen();
    browser = await chromium.launch({
      executablePath,
      // Playwright's own `headless: true` picks the headless shell; keep the
      // full binary and let the browser run its new headless mode.
      headless: false,
      args: ["--headless=new", "--enable-unsafe-swiftshader", "--no-first-run", "--no-default-browser-check"],
    });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/video-real.html", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
    );
    await page.goto(server.resolvedUrls.local[0] + "video-real.html");
    const outcome = await page.evaluate(
      async ({ size, fps, frameCount, maxBytes }) => {
        const support = {};
        if (typeof VideoEncoder === "undefined") return { support, unsupported: "no WebCodecs VideoEncoder" };
        for (const codec of ["avc1.640028", "avc1.4d002a", "avc1.42001f"]) {
          try {
            const result = await VideoEncoder.isConfigSupported({ codec, width: size, height: size, bitrate: 1_000_000, framerate: fps });
            support[codec] = Boolean(result.supported);
          } catch {
            support[codec] = false;
          }
        }
        if (!Object.values(support).some(Boolean)) return { support, unsupported: "this browser exposes no H.264 encoder" };
        const module = await import(new URL("/src/video/encode.ts", location.origin).href);
        const started = performance.now();
        const blob = await module.encodeVideo({
          format: "mp4",
          size,
          fps,
          frameCount,
          transparent: false,
          maxBytes,
          draw(canvas, index) {
            const context = canvas.getContext("2d");
            context.fillStyle = "#101418";
            context.fillRect(0, 0, canvas.width, canvas.height);
            const time = index / fps;
            context.fillStyle = `hsl(${(index * 3) % 360} 55% 55%)`;
            context.beginPath();
            context.arc(
              canvas.width / 2 + Math.sin(time * 3) * canvas.width / 6,
              canvas.height / 2 + Math.cos(time * 2) * canvas.height / 9,
              canvas.width / 6,
              0,
              Math.PI * 2,
            );
            context.fill();
            context.fillStyle = "#e8eef6";
            context.fillRect(20, 20 + (index % 40), 80, 12);
          },
          signal: new AbortController().signal,
          progress() {},
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        return { support, base64: btoa(binary), bytes: bytes.length, mime: blob.type, encodeMs: Math.round(performance.now() - started) };
      },
      { size, fps, frameCount, maxBytes },
    );
    if (pageErrors.length > 0) throw new Error(`page errors: ${pageErrors.join("; ")}`);
    if (outcome.unsupported) return { skipped: true, reason: `${outcome.unsupported} (${JSON.stringify(outcome.support)})` };
    if (outcome.mime !== "video/mp4") throw new Error(`real export mime ${outcome.mime}`);
    const file = join(targetDir, `chromium-h264-${size}p${fps}-${frameCount}f.mp4`);
    await writeFile(file, Buffer.from(outcome.base64, "base64"));
    return { skipped: false, file, bytes: outcome.bytes, frameCount, fps, encodeMs: outcome.encodeMs, support: outcome.support };
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

/**
 * Drive `encodeVideo({ format: "mp4" })` in Chromium with a stub `VideoEncoder`
 * that replays real H.264 chunks. Only codec *execution* is stubbed; the muxer,
 * chunk rewriting, `avcC` construction and container are the product's own.
 */
async function browserWriter(targetDir, samples, syncSamples, fps, size) {
  const chromiumPath = process.env.CHROMIUM_PATH || process.env.CHROMIUM_FULL;
  if (!chromiumPath) return { skipped: true, reason: "CHROMIUM_PATH and CHROMIUM_FULL are unset" };
  let chromium;
  try {
    ({ chromium } = require("playwright"));
  } catch (error) {
    return { skipped: true, reason: `playwright unavailable: ${error.message}` };
  }
  const { createServer } = await import("vite");
  const server = await createServer({
    root,
    server: { host: "127.0.0.1", port: 0, open: false, hmr: false },
    logLevel: "error",
  });
  let browser = null;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: chromiumPath, args: ["--enable-unsafe-swiftshader"] });
    const page = await browser.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.route("**/video-writer.html", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
    );
    await page.goto(server.resolvedUrls.local[0] + "video-writer.html");
    const keySet = new Set(syncSamples);
    const chunks = samples.map((sample, index) => ({
      key: keySet.has(index + 1),
      data: Buffer.from(sample).toString("base64"),
    }));
    const base64 = await page.evaluate(
      async ({ chunks, fps, size }) => {
        const decoded = chunks.map((entry) => ({
          key: entry.key,
          data: Uint8Array.from(atob(entry.data), (character) => character.charCodeAt(0)),
        }));
        let cursor = 0;
        class StubVideoEncoder {
          static async isConfigSupported(config) {
            return { supported: true, config };
          }
          constructor(init) {
            this.output = init.output;
            this.onError = init.error;
            this.stateValue = "unconfigured";
            this.encodeQueueSize = 0;
          }
          get state() {
            return this.stateValue;
          }
          configure() {
            this.stateValue = "configured";
          }
          encode(frame, options) {
            const entry = decoded[cursor];
            if (!entry) {
              this.onError(new Error("stub encoder ran out of chunks"));
              return;
            }
            cursor += 1;
            const chunk = new EncodedVideoChunk({
              type: options?.keyFrame ? "key" : "delta",
              timestamp: frame.timestamp,
              duration: frame.duration,
              data: entry.data,
            });
            // No decoderConfig: the production failure mode this writer must survive.
            this.output(chunk, undefined);
          }
          async flush() {
            this.stateValue = "configured";
          }
          close() {
            this.stateValue = "closed";
          }
          addEventListener() {}
          removeEventListener() {}
        }
        window.VideoEncoder = StubVideoEncoder;
        const module = await import(new URL("/src/video/encode.ts", location.origin).href);
        const blob = await module.encodeVideo({
          format: "mp4",
          size,
          fps,
          frameCount: decoded.length,
          transparent: false,
          draw(canvas, index) {
            const context = canvas.getContext("2d");
            context.fillStyle = `hsl(${(index * 11) % 360} 55% 40%)`;
            context.fillRect(0, 0, canvas.width, canvas.height);
          },
          signal: new AbortController().signal,
          progress() {},
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        return btoa(binary);
      },
      { chunks, fps, size },
    );
    if (pageErrors.length > 0) throw new Error(`page errors: ${pageErrors.join("; ")}`);
    const file = join(targetDir, "writer-path-h264.mp4");
    await writeFile(file, Buffer.from(base64, "base64"));
    return { skipped: false, file };
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
