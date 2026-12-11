/* Where the main IMsoaringInstruct checkout is: the club server, the
   corrections, the built content and the phone app live there. Defaults to
   a sibling folder; set SPL_MAIN to point somewhere else. */
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const here = fileURLToPath(new URL(".", import.meta.url));
export const MAIN = resolve(process.env.SPL_MAIN || resolve(here, "../IMsoaringInstruct"));
export const mainFile = f => pathToFileURL(resolve(MAIN, f));
