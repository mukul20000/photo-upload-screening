// #secure
import { realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { THRESHOLDS } from '../config/constants.js';

/**
 * Face detection with @vladmandic/human on the pure-WASM TensorFlow.js backend (no native
 * tfjs-node build). Model weights and the WASM binaries are loaded from the locally
 * installed, lockfile-pinned packages — never from the library's default CDN — so the
 * worker needs no network egress and the weights are covered by the dependency audit.
 */

interface HumanFace {
  score: number;
  boxScore: number;
  /** Face-mesh confidence; only populated when the mesh model runs. */
  faceScore?: number;
  box: [number, number, number, number];
}
interface HumanResult {
  face: HumanFace[];
}
interface HumanTensor {
  dispose(): void;
}
interface HumanInstance {
  load(): Promise<void>;
  init(): Promise<void>;
  detect(input: HumanTensor): Promise<HumanResult & { error?: string | null }>;
  tf: {
    tensor3d(values: Uint8Array, shape: [number, number, number], dtype: 'int32'): HumanTensor;
    engine(): { startScope(): void; endScope(): void };
  };
}
type HumanCtor = new (config: Record<string, unknown>) => HumanInstance;

const require = createRequire(import.meta.url);

let human: HumanInstance | null = null;

const MAX_MODEL_FILE_BYTES = 64 * 1024 * 1024;

/**
 * TF.js loads weights with fetch(), and Node's fetch has no file:// support. Inside the
 * worker process, replace fetch with a loader that only serves regular files contained in
 * the installed models directory and refuses every other URL — the analysis worker has
 * no legitimate reason to reach the network.
 */
function installLocalOnlyFetch(modelsDir: string): void {
  const root = realpathSync(modelsDir);
  const localFetch = async (input: string | URL | Request): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.protocol !== 'file:') throw new Error('EgressBlocked');
    const resolved = realpathSync(fileURLToPath(url));
    const relative = path.relative(root, resolved);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative) || !/^[a-z0-9-]+\.(json|bin)$/i.test(relative)) {
      throw new Error('ModelPathRejected');
    }
    const info = statSync(resolved);
    if (!info.isFile() || info.size > MAX_MODEL_FILE_BYTES) throw new Error('ModelPathRejected');
    const body = await readFile(resolved);
    const type = resolved.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    return new Response(body, { status: 200, headers: { 'Content-Type': type } });
  };
  globalThis.fetch = localFetch as typeof fetch;
}

export async function initFaceDetector(): Promise<void> {
  if (human) return;
  // The package's exports map does not expose the WASM build by subpath, so it is resolved
  // from the installed package's own dist directory (fixed, not caller-influenced).
  const humanDistDir = path.dirname(require.resolve('@vladmandic/human'));
  const { Human } = require(path.join(humanDistDir, 'human.node-wasm.js')) as { Human: HumanCtor };
  const modelsDir = path.resolve(humanDistDir, '..', 'models');
  const wasmDir = path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm'));
  installLocalOnlyFetch(modelsDir);

  const instance = new Human({
    backend: 'wasm',
    wasmPath: `${wasmDir}${path.sep}`,
    wasmPlatformFetch: false,
    modelBasePath: `${pathToFileURL(modelsDir).href}/`,
    debug: false,
    async: true,
    warmup: 'none',
    cacheSensitivity: 0,
    filter: { enabled: false },
    face: {
      enabled: true,
      detector: { enabled: true, rotation: false, maxDetected: 5, minConfidence: THRESHOLDS.minFaceConfidence, return: false },
      // The mesh model is a second-stage verifier: BlazeFace alone scored a coffee mug at
      // 0.51 (accepted as a face). Mesh rejects such candidates for ~1–5 ms per image.
      mesh: { enabled: true },
      attention: { enabled: false },
      iris: { enabled: false },
      description: { enabled: false },
      emotion: { enabled: false },
      antispoof: { enabled: false },
      liveness: { enabled: false },
    },
    body: { enabled: false },
    hand: { enabled: false },
    object: { enabled: false },
    gesture: { enabled: false },
    segmentation: { enabled: false },
  });
  await instance.init();
  await instance.load();
  human = instance;
}

export interface FaceSummary {
  faceCount: number;
  /** Largest face box area divided by image area. */
  faceAreaRatio: number;
}

export async function detectFaces(rgb: Buffer, width: number, height: number): Promise<FaceSummary> {
  if (!human) throw new Error('DetectorNotReady');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || rgb.length !== width * height * 3) {
    throw new Error('DetectorInputShape');
  }
  const tensor = human.tf.tensor3d(new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.length), [height, width, 3], 'int32');
  try {
    const result = await human.detect(tensor);
    if ('error' in result && result.error) throw new Error('DetectorFailed');
    // A face counts only when the detector AND the mesh verifier both agree.
    const faces = result.face.filter(
      (f) => (f.boxScore ?? 0) >= THRESHOLDS.minFaceConfidence && (f.faceScore ?? 0) >= THRESHOLDS.minFaceMeshScore,
    );
    const imageArea = width * height;
    let largest = 0;
    for (const face of faces) {
      const [, , w, h] = face.box;
      const area = Math.max(0, w) * Math.max(0, h);
      if (area > largest) largest = area;
    }
    return { faceCount: faces.length, faceAreaRatio: Math.min(1, largest / imageArea) };
  } finally {
    tensor.dispose();
  }
}
// #secure
