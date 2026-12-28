import type { HlcTimestamp } from '@tessera/schemas';

/**
 * Creates a fresh Hybrid Logical Clock (HLC) anchored at the current physical time.
 */
export const createHlc = (deviceId: string, nowMs: number = Date.now()): HlcTimestamp => ({
  physical: Math.max(0, Math.floor(nowMs)),
  logical: 0,
  deviceId,
});

/**
 * Advances the local HLC for a locally originated event (Kulkarni et al., 2014).
 * Guarantees strict monotonicity even when wall-clock time pauses or steps backward.
 */
export const tickHlc = (
  local: HlcTimestamp,
  nowMs: number = Date.now(),
): HlcTimestamp => {
  const safeNow = Math.max(0, Math.floor(nowMs));
  if (safeNow > local.physical) {
    return {
      physical: safeNow,
      logical: 0,
      deviceId: local.deviceId,
    };
  }
  return {
    physical: local.physical,
    logical: local.logical + 1,
    deviceId: local.deviceId,
  };
};

/**
 * Merges a remote HLC into the local HLC upon receiving a synced delta.
 * Ensures causal ordering: the resulting clock is strictly greater than both
 * the local and remote clocks.
 */
const MAX_VALID_DATE_MS = 8_640_000_000_000_000 - 1_000;
const MAX_CLOCK_DRIFT_MS = 365 * 24 * 60 * 60 * 1000;

export const receiveHlc = (
  local: HlcTimestamp,
  remote: HlcTimestamp,
  nowMs: number = Date.now(),
): HlcTimestamp => {
  const safeNow = Math.min(MAX_VALID_DATE_MS, Math.max(0, Math.floor(nowMs)));
  const maxAllowedPhysical = Math.min(MAX_VALID_DATE_MS, safeNow + MAX_CLOCK_DRIFT_MS);
  const clampedRemote = Math.min(
    maxAllowedPhysical,
    Math.max(0, Number.isFinite(remote.physical) ? Math.floor(remote.physical) : 0),
  );
  const safeRemoteLogical =
    Number.isFinite(remote.logical) && remote.logical >= 0 ? Math.floor(remote.logical) : 0;
  const safeLocalLogical =
    Number.isFinite(local.logical) && local.logical >= 0 ? Math.floor(local.logical) : 0;
  const nextPhysical = Math.max(local.physical, clampedRemote, safeNow);

  let nextLogical = 0;
  if (nextPhysical === local.physical && nextPhysical === clampedRemote) {
    nextLogical = Math.max(safeLocalLogical, safeRemoteLogical) + 1;
  } else if (nextPhysical === local.physical) {
    nextLogical = safeLocalLogical + 1;
  } else if (nextPhysical === clampedRemote) {
    nextLogical = safeRemoteLogical + 1;
  }

  return {
    physical: nextPhysical,
    logical: nextLogical,
    deviceId: local.deviceId,
  };
};

/**
 * Total deterministic ordering between two HLC timestamps:
 * physical -> logical -> deviceId (lexicographical tie-breaker).
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 */
export const compareHlc = (a: HlcTimestamp, b: HlcTimestamp): -1 | 0 | 1 => {
  if (a.physical !== b.physical) {
    return a.physical > b.physical ? 1 : -1;
  }
  if (a.logical !== b.logical) {
    return a.logical > b.logical ? 1 : -1;
  }
  if (a.deviceId !== b.deviceId) {
    return a.deviceId > b.deviceId ? 1 : -1;
  }
  return 0;
};

/**
 * Lifts a legacy ISO timestamp (+ optional Lamport counter) into an HLC stamp
 * so pre-HLC deltas already stored in the database merge cleanly.
 */
export const hlcFromLegacyTimestamp = (
  isoTimestamp: string | undefined,
  deviceId: string,
  logical = 0,
): HlcTimestamp => {
  const parsed = isoTimestamp ? new Date(isoTimestamp).getTime() : 0;
  return {
    physical: Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0,
    logical: Number.isFinite(logical) && logical >= 0 ? Math.floor(logical) : 0,
    deviceId,
  };
};

/**
 * Picks the higher of two HLC timestamps.
 */
export const maxHlc = (a: HlcTimestamp, b: HlcTimestamp): HlcTimestamp =>
  compareHlc(a, b) >= 0 ? a : b;
