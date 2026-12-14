// The host authenticates the request and checks Host/Origin before dispatch.
// Keep one mutation lock per console, including while reading the request body.
export function createFoundationApi({
  workspace,
  manageNode,
  maxBytes,
  authorize,
}) {
  let busy = false;
  return async function dispatch(req, url, json) {
    const route = url.pathname;
    const match =
      /^\/api\/foundation\/(?:profiles\/(local|dev|test|main)|devnet)(\/genesis)?$/.exec(
        route,
      );
    const profile = match && workspace.networks[match[1] || "dev"];
    if (req.method === "GET") {
      if (route === "/api/foundation")
        return json(
          200,
          await workspace.inventory(url.searchParams.get("network")),
        );
      if (route === "/api/foundation/release")
        return json(200, await workspace.release());
      if (profile)
        return json(
          200,
          match[2] ? profile.publicGenesis() : await profile.status(),
        );
    }
    const vault = route === "/api/foundation/vault";
    if (
      req.method !== "POST" ||
      (!vault && !(profile && !match[2]) && route !== "/api/node-manager")
    )
      return json(404, { error: "Not found" });
    if (busy)
      return json(409, { error: "Wait for the current operation to finish." });
    if (
      req.headers["content-type"]?.split(";")[0].trim() !== "application/json"
    )
      return json(415, { error: "Use application/json" });
    busy = true;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBytes) return json(413, { error: "Request too large" });
        chunks.push(chunk);
      }
      let input;
      try {
        input = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return json(400, { error: "Invalid JSON" });
      }
      if (!input || typeof input !== "object" || Array.isArray(input))
        return json(400, { error: "Expected a JSON object" });
      const denied = await authorize({ vault, profile, input });
      if (denied) return json(denied.status, { error: denied.error });
      if (vault) return json(200, await workspace.vault(input));
      if (profile) return json(200, await profile.act(input));
      if (
        input.action === "deploy" &&
        Object.hasOwn(workspace.networks, input.network) &&
        workspace.networks[input.network].created()
      )
        return json(409, {
          error:
            "Use Add node in this network profile to join its genesis and peers.",
        });
      const result = await manageNode(input);
      if (
        input.action === "cleanup-preview" &&
        input.scope !== "reset" &&
        JSON.parse(result.stdout).hosts?.some((host) => host.nodes?.length)
      )
        return json(409, {
          error:
            "Use Foundation Nodes to back up each installation before removal.",
        });
      return json(200, result);
    } finally {
      busy = false;
    }
  };
}
