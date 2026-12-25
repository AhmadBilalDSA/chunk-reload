import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createSvelteKitErrorHandler } from "../dist/svelte.js";

function mockBrowser(t: any) {
  const store = new Map<string, string>();
  const listeners = new Map<string, (event: unknown) => void>();
  let reloads = 0;
  let blocked = false;
  const globals = {
    window: {
      __CHUNK_RELOAD_DEPLOY_ID: "new",
      addEventListener(type: string, listener: (event: unknown) => void) {
        listeners.set(type, listener);
      },
      removeEventListener(type: string) {
        listeners.delete(type);
      },
    },
    document: undefined,
    sessionStorage: {
      getItem: (key: string) => {
        if (blocked) throw new Error("storage blocked");
        return store.get(key) ?? null;
      },
      setItem: (key: string, value: string) => store.set(key, value),
    },
    location: {
      reload() {
        reloads++;
      },
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return {
    store,
    listeners,
    get reloads() {
      return reloads;
    },
    setBlocked(value: boolean) {
      blocked = value;
    },
  };
}

test("the svelte subpath is exported without core runtime dependencies", () => {
  const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  assert.deepEqual(packageJson.exports["./svelte"], {
    types: "./dist/svelte.d.ts",
    import: "./dist/svelte.js",
  });
  assert.deepEqual(packageJson.sideEffects, [packageJson.exports["./install"].import]);
  assert.equal(packageJson.dependencies, undefined);
});

test("createSvelteKitErrorHandler is safe in SSR", (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  Reflect.deleteProperty(globalThis, "window");

  for (const key of ["sessionStorage", "location"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {
      configurable: true,
      get() {
        throw new Error(`${key} must not be touched during SSR`);
      },
    });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  const forwarded: unknown[] = [];
  const handler = createSvelteKitErrorHandler({
    handleError(input) {
      forwarded.push(input);
    },
  });
  const failure = new TypeError("Failed to fetch dynamically imported module");
  assert.doesNotThrow(() => handler(failure));
  assert.deepEqual(forwarded, [failure]);
});

test("SvelteKit handler reloads chunk errors and forwards other errors", (t) => {
  const browser = mockBrowser(t);
  const forwarded: unknown[] = [];
  const contexts: unknown[] = [];
  const handler = createSvelteKitErrorHandler({
    onBeforeReload(context) {
      contexts.push(context);
      assert.equal(browser.store.get("chunk-reload:once"), "1");
    },
    handleError(input) {
      forwarded.push(input);
    },
  });

  const failure = new TypeError("Failed to fetch dynamically imported module");
  const notFound = { status: 404, statusText: "Not Found" };
  handler(notFound);
  assert.deepEqual(forwarded, [notFound]);
  assert.equal(browser.reloads, 0);
  assert.equal(browser.store.size, 0);

  handler(failure);
  assert.equal(browser.reloads, 1);
  assert.deepEqual(forwarded, [notFound]);
  assert.deepEqual(contexts, [
    { error: failure, previousDeployId: null, nextDeployId: "new" },
  ]);
  assert.equal(browser.store.get("chunk-reload:once"), "1");

  // The one-reload guard falls through to the user's handler.
  handler(failure);
  assert.equal(browser.reloads, 1);
  assert.deepEqual(forwarded, [notFound, failure]);

  browser.store.clear();
  const wrapped = new Error("route load failed", { cause: failure });
  handler(wrapped);
  assert.equal(browser.reloads, 2);
  assert.equal(forwarded.length, 2);
  assert.equal((contexts[1] as { error: unknown }).error, wrapped);

  browser.store.clear();
  const navigationFailure = new TypeError(
    "Failed to fetch dynamically imported module: /_app/immutable/nodes/1.js",
  );
  const navigationInput = {
    error: navigationFailure,
    status: 500,
    message: "Navigation failed",
  };
  handler(navigationInput);
  assert.equal(browser.reloads, 3);
  assert.equal(forwarded.length, 2);
  assert.equal((contexts[2] as { error: unknown }).error, navigationFailure);
});

test("SvelteKit handler forwards onBeforeReload, deployId and custom storageKey", (t) => {
  const browser = mockBrowser(t);
  const forwarded: unknown[] = [];
  const contexts: unknown[] = [];
  const handler = createSvelteKitErrorHandler({
    storageKey: "custom:once",
    deployId: "next-custom",
    onBeforeReload(context) {
      contexts.push(context);
    },
    handleError(input) {
      forwarded.push(input);
    },
  });

  const failure = new TypeError("Loading chunk 9 failed");
  handler(failure);
  assert.equal(browser.reloads, 1);
  assert.equal(browser.store.get("custom:once"), "1");
  assert.equal(browser.store.has("chunk-reload:once"), false);
  assert.equal(
    browser.store.get("chunk-reload:deploy"),
    JSON.stringify({ previous: null, next: "next-custom" }),
  );
  assert.deepEqual(contexts, [
    { error: failure, previousDeployId: null, nextDeployId: "next-custom" },
  ]);

  handler(failure);
  assert.equal(browser.reloads, 1);
  assert.deepEqual(forwarded, [failure]);

  browser.store.clear();
  browser.setBlocked(true);
  handler(failure);
  browser.setBlocked(false);
  assert.equal(browser.reloads, 1);
  assert.deepEqual(forwarded, [failure, failure]);
});
