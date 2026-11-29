import { readKill, requestKill } from "browsewalker/killfile";
import { killFile } from "./files";

/** The dashboard button writes the same kill file the agent watches, so all three triggers share one abort signal. */
export function pressKill(reason = "dashboard kill button") {
  requestKill(killFile(), "dashboard", reason);
  return readKill(killFile());
}

export const killState = () => readKill(killFile());
