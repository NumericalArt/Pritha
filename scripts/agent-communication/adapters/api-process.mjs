// Executor adapter for a local API process agent (`api-process-v1`). The
// specialist's own verified HTTP function does the work. The host sends one
// request through `requestChildProduct`, which pins the destination to the
// agent's managed service record and protected route, and reports what came
// back in a closed set of outcomes. Nothing here retries.
import { observeChildRuntime, requestChildProduct } from "../../lib/child-interaction.mjs";

export const EXECUTOR_KIND = "api-process-v1";

/** Availability by service record and `/health`; sends no product input. */
export async function observeApiProcess(projectPath, options = {}) {
  let observed;
  try { observed = await (options.observeRuntime || observeChildRuntime)(projectPath, { fetchImpl: options.fetchImpl }); }
  catch { return { running: false }; }
  return observed?.state === "running" && typeof observed.upstream === "string" ? { running: true, upstream: observed.upstream } : { running: false };
}

/** One product request. Never throws. Outcomes:
 * `output` (2xx with a body), `http_error` (the status only), `aborted` (the
 * signal fired before a response), `not_sent` (refused before the product
 * request), `invalid_response` and `unavailable` (the connection failed; the
 * specialist may or may not have received the request). */
export async function executeApiProcess({ projectPath, upstream, route, input, signal }, options = {}) {
  try {
    const response = await (options.requestProduct || requestChildProduct)({ projectPath, upstream, definition: { path: route }, input, signal, fetchImpl: options.fetchImpl });
    return response.ok ? { kind: "output", output: response.output } : { kind: "http_error", status: response.status };
  } catch (error) {
    switch (error?.code) {
      case "agent_request_timeout": return { kind: "aborted" };
      // Thrown by the input, endpoint and identity checks that precede the product request.
      case "agent_input_invalid": case "agent_endpoint_invalid": case "agent_runtime_unverified": return { kind: "not_sent" };
      case "agent_response_too_large": return { kind: "invalid_response", reason: "output_too_large" };
      case "agent_response_invalid": return { kind: "invalid_response", reason: "response_invalid" };
      default: return { kind: "unavailable" };
    }
  }
}
