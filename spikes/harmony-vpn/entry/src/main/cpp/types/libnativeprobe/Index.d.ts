/** Adds two finite numbers; throws for invalid arguments or a non-finite result. */
export const add: (left: number, right: number) => number;

/** Reports the actual compiled module mode: "native-only" or "go". */
export const getProbeMode: () => string;

/** Calls Go using two finite int32 integers; throws if disabled or invalid. */
export const goAdd: (left: number, right: number) => number;
