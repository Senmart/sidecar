import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const reader = fileURLToPath(new URL("../../cockpit/engines/sidecar_feedback.py", import.meta.url));
export function readWritingFeedback(scene, persona, thread = "") {
  return execFileSync("python3", [reader], {
    input:JSON.stringify({scene,persona,thread}), encoding:"utf8", maxBuffer:16 * 1024 * 1024
  });
}
