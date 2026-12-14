import type { TestProject } from "vitest/node";
import { readLocalSupabase, type LocalSupabase } from "../local-supabase";

declare module "vitest" {
  export interface ProvidedContext {
    supabase: LocalSupabase;
  }
}

export type { LocalSupabase };

export default function setup(project: TestProject) {
  // supabase-js needs the native WebSocket that Node 22 brought. Without it every test
  // fails with an error that reads like a bug in the change under test (gotchas.md).
  if (typeof WebSocket === "undefined") {
    throw new Error(
      `The database tests need Node 22 or later, and this is Node ${process.versions.node}. ` +
        "Switch with `nvm use 26.8.2` (or any later version you have), then run them again.",
    );
  }
  project.provide("supabase", readLocalSupabase());
}
