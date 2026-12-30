/**
 * Kamal Traders Stock Register - Cloudflare Worker
 *
 * Required Worker secrets:
 *   GITHUB_TOKEN  Fine-grained GitHub token with Contents: Read and write
 *   ADMIN_KEY     Long random secret used by the register's admin screen
 *
 * Required Worker variables:
 *   GITHUB_OWNER  GitHub username or organization
 *   GITHUB_REPO   Repository name
 *   GITHUB_BRANCH Branch containing the data file (usually main)
 *   DATA_PATH     Repository path (default: data/stock-data.json)
 */
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key",
    "Cache-Control": "no-store"
  }
});

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
    }});
    if (!["GET", "PUT"].includes(request.method)) return json({error:"Method not allowed"},405);
    if (!env.GITHUB_TOKEN || !env.ADMIN_KEY || !env.GITHUB_OWNER || !env.GITHUB_REPO)
      return json({error:"Worker is not fully configured. Check secrets and variables."},500);

    if (request.method === "PUT") {
      const supplied = request.headers.get("X-Admin-Key") || "";
      if (supplied.length !== env.ADMIN_KEY.length ||
          ![...supplied].every((c,i)=>c===env.ADMIN_KEY[i]))
        return json({error:"Unauthorized"},401);
    }

    const branch = env.GITHUB_BRANCH || "main";
    const path = env.DATA_PATH || "data/stock-data.json";
    const api = `https://api.github.com/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
    const headers = {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Kamal-Traders-Stock-Register"
    };

    try {
      const currentResponse = await fetch(`${api}?ref=${encodeURIComponent(branch)}`, {headers});
      if (request.method === "GET") {
        if (currentResponse.status === 404) return json({error:"GitHub data file not found. Use Publish local data once to create it."},404);
        if (!currentResponse.ok) return json({error:`GitHub read failed (${currentResponse.status})`},502);
        const file = await currentResponse.json();
        const decoded = Uint8Array.from(atob(file.content.replace(/\s/g,"")), c => c.charCodeAt(0));
        const data = JSON.parse(new TextDecoder().decode(decoded));
        return json({data, sha:file.sha});
      }

      const body = await request.json();
      if (!body || !body.data || !Array.isArray(body.data.items) || !Array.isArray(body.data.categories))
        return json({error:"Invalid data payload"},400);
      let sha;
      if (currentResponse.ok) sha = (await currentResponse.json()).sha;
      else if (currentResponse.status !== 404) return json({error:`GitHub lookup failed (${currentResponse.status})`},502);

      const bytes = new TextEncoder().encode(JSON.stringify(body.data, null, 2));
      let binary = "";
      for (let i=0;i<bytes.length;i+=0x8000) binary += String.fromCharCode(...bytes.subarray(i,i+0x8000));
      const content = btoa(binary);
      const update = await fetch(api, {
        method:"PUT", headers:{...headers,"Content-Type":"application/json"},
        body:JSON.stringify({
          message:`Update stock register data (${new Date().toISOString()})`,
          content, branch, ...(sha ? {sha} : {})
        })
      });
      const result = await update.json();
      if (update.status === 409 || update.status === 422)
        return json({error:"GitHub detected a file conflict. Reload cloud data and try again."},409);
      if (!update.ok) return json({error:result.message || `GitHub write failed (${update.status})`},502);
      return json({ok:true, commit:result.commit?.sha || null});
    } catch (error) {
      return json({error:error.message || "Unexpected server error"},500);
    }
  }
};
