/**
 * @fileoverview Strongly-typed Chrome Extension runtime message contracts bridging
 * Content Scripts, Options Sandbox, Service Worker, and Offscreen Inference Host.
 */

import type { OnnxModelStatus } from '../laya/engine';
import type { PredictionResult, StateInput } from '../laya/types';
import type { LockInQuestions, LockInSettings } from './defaults';
import type { PostDecision } from './scoring';
import type { TopicRules } from './topics';

export interface BatchPredictRequestMessage {
  readonly type: 'X_LOCKIN_PREDICT_BATCH';
  readonly target?: 'offscreen';
  readonly states: StateInput[];
  readonly settings: LockInSettings;
  readonly clientId?: string;
  readonly preview?: boolean;
}

export interface BatchPredictResponse {
  readonly ok: true;
  readonly decisions: PostDecision[];
  readonly rawPredictions: PredictionResult<LockInQuestions>[];
  readonly modelStatus: OnnxModelStatus;
}

export interface ErrorResponse {
  readonly ok: false;
  readonly error: string;
}

export interface LoadOnnxModelMessage {
  readonly type: 'X_LOCKIN_LOAD_ONNX';
  readonly target?: 'offscreen';
  readonly modelSourceUrl: string;
}

export interface GetModelStatusMessage {
  readonly type: 'X_LOCKIN_MODEL_STATUS';
  readonly target?: 'offscreen';
}

export interface ModelStatusResponse {
  readonly ok: true;
  readonly status: OnnxModelStatus;
}

export interface RecordStatsMessage {
  readonly type: 'X_LOCKIN_RECORD_STATS';
  readonly evaluated: number;
  readonly signal: number;
  readonly filtered: number;
  readonly borderline: number;
  readonly peeked?: number;
}

export type RuntimeMessage =
  | { readonly type: 'X_LOCKIN_GPU_STATUS' }
  | { readonly type: 'X_LOCKIN_GPU_LOAD' }
  | ({ readonly type: 'X_LOCKIN_SAVE_TOPICS' } & TopicRules)
  | ({ readonly type: 'X_LOCKIN_CLASSIFY'; readonly states: readonly StateInput[] } & Partial<TopicRules>)
  | { readonly type: 'X_LOCKIN_MODEL_BUSY' }
  | { readonly type: 'X_LOCKIN_CLIENT_VISIBILITY'; readonly active: boolean }
  | { readonly type: 'X_LOCKIN_CANCEL_CLIENT'; readonly target: 'offscreen'; readonly clientId: string }
  | { readonly type: 'X_LOCKIN_APPLY_SETTINGS'; readonly settings: LockInSettings }
  | { readonly type: 'X_LOCKIN_SET_ENABLED'; readonly enabled: boolean }
  | { readonly type: 'X_LOCKIN_PAUSE' }
  | { readonly type: 'X_LOCKIN_RESUME' }
  | { readonly type: 'X_LOCKIN_SHUTDOWN'; readonly target: 'offscreen' }
  | BatchPredictRequestMessage
  | LoadOnnxModelMessage
  | GetModelStatusMessage
  | RecordStatsMessage;
