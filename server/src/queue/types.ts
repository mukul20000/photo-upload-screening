// #secure
import type { AllowedMime } from '../config/constants.js';

/** IPC contract between the API process and contained analysis workers. */
export type WorkerRequest =
  | { taskId: string; kind: 'prepare'; input: Uint8Array; detectedMime: AllowedMime }
  | { taskId: string; kind: 'inspect'; jpeg: Uint8Array };

export type PrepareResult =
  | { outcome: 'undecodable' }
  | {
      outcome: 'decoded';
      /** Oriented dimensions of the source image (used for the resolution rule). */
      width: number;
      height: number;
      /** EXIF-normalised, metadata-stripped JPEG (quality 90, longest edge ≤ 4096). */
      normalized: Uint8Array;
      /** 64-bit dHash as 16 lowercase hex characters. */
      dHash: string;
    };

export interface InspectResult {
  blurScore: number;
  faceCount: number;
  /** Largest detected face area / image area, 0 when no face. */
  faceAreaRatio: number;
}

export type WorkerResponse =
  | { taskId: string; ok: true; kind: 'prepare'; result: PrepareResult }
  | { taskId: string; ok: true; kind: 'inspect'; result: InspectResult }
  | { taskId: string; ok: false };

export type WorkerReady = { ready: true } | { ready: false };
// #secure
