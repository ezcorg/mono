// SPDX-License-Identifier: AGPL-3.0-only
/* @refresh reload */
// First: zod must see its config before it loads (src/lib/zod-jitless.ts).
import "./lib/zod-jitless";
import { render } from "solid-js/web";
import App from "./App";

render(() => <App />, document.getElementById("root") as HTMLElement);
