import { reloadOnce } from "./install.js";
import type { ChunkReloadOptions, ReloadOnceOverrides } from "./install.js";

export interface SvelteKitChunkReloadOptions extends ChunkReloadOptions, ReloadOnceOverrides {
  /** Called with the original argument when the error does not trigger a reload. */
  handleError?: (input: unknown) => void | Promise<void>;
}

function unwrapSvelteKitError(input: unknown): unknown {
  if (typeof input === "object" && input !== null && "error" in input) {
    const inner = (input as { error: unknown }).error;
    if (inner !== undefined) return inner;
  }
  return input;
}

/**
 * Create a SvelteKit client `handleError` hook that reloads once for
 * chunk-load failures and forwards other errors to the optional handler.
 */
export function createSvelteKitErrorHandler(
  options?: SvelteKitChunkReloadOptions,
): (input: unknown) => void | Promise<void> {
  return (input: unknown): void | Promise<void> => {
    if (typeof window !== "undefined") {
      const reloaded = reloadOnce(unwrapSvelteKitError(input), options, {
        deployId: options?.deployId,
        storageKey: options?.storageKey,
      });
      if (reloaded) return;
    }
    return options?.handleError?.(input);
  };
}
