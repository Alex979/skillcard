/**
 * The `core` vendor chunk (`GET /api/card-runtime?chunk=core`).
 *
 * Built by `src/server/cardBuild.ts` into a single IIFE and injected as inline
 * script text ahead of the card's own bundle. It publishes React, the jsx
 * runtimes and `@skillcard/kit` on `window.__SC_MODULES`, and `window.__SC_BOOT`
 * — everything a compiled card needs, with no network fetch of any kind.
 */
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import * as JsxRuntime from "react/jsx-runtime";
import * as JsxDevRuntime from "react/jsx-dev-runtime";
import * as Kit from "../index";
import { boot } from "./boot";
import { moduleValue, registry } from "./registry";

const modules = registry();

modules["react"] = moduleValue(React);
modules["react-dom"] = moduleValue(ReactDOM);
modules["react-dom/client"] = moduleValue(ReactDOMClient);
modules["react/jsx-runtime"] = moduleValue(JsxRuntime);
// Bun's bundler emits calls to the *dev* automatic runtime regardless of the
// `jsx.development` flag (verified against Bun 1.3.14), so the registry has to
// answer for it. With NODE_ENV=production this is React's 343-byte production
// jsx-dev shim, not the development one.
modules["react/jsx-dev-runtime"] = moduleValue(JsxDevRuntime);
modules["@skillcard/kit"] = moduleValue(Kit);

window.__SC_BOOT = boot;
