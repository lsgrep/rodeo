const minute = 60_000;

/** A run that prints nothing for this long is stuck. */
export const silenceLimitMs = 20 * minute;
/** A run that keeps working may take hours. This only ends one that never would. */
export const runLimitMs = 24 * 60 * minute;
