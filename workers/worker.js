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

const retryableStatus = status => status === 429 || status >= 500;

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
    }});
    if (!["GET", "PUT"].includes(request.method)) return json({error:"Method not allowed"},405);
    if (!env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO ||
        (request.method === "PUT" && !env.ADMIN_KEY))
      return json({error:"Worker is not fully configured. Check secrets and variables."},500);

    let body;
    if (request.method === "PUT") {
      const supplied = request.headers.get("X-Admin-Key") || "";
      if (supplied.length !== env.ADMIN_KEY.length ||
          ![...supplied].every((c,i)=>c===env.ADMIN_KEY[i]))
        return json({error:"Unauthorized"},401);
      try { body = await request.json() }
      catch { return json({error:"Request body must be valid JSON."},400) }
      if (!body || !body.data || !Array.isArray(body.data.items) || !Array.isArray(body.data.categories))
        return json({error:"Invalid data payload"},400);
      if (body.expectedSha !== null && body.expectedSha !== undefined &&
          (typeof body.expectedSha !== "string" || !body.expectedSha))
        return json({error:"Invalid expected GitHub SHA."},400);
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
        if (!currentResponse.ok)
          return json({error:`GitHub read failed (${currentResponse.status})`,retryable:retryableStatus(currentResponse.status)},502);
        const file = await currentResponse.json();
        const decoded = Uint8Array.from(atob(file.content.replace(/\s/g,"")), c => c.charCodeAt(0));
        const data = JSON.parse(new TextDecoder().decode(decoded));
        return json({data, sha:file.sha});
      }

      let sha;
      if (currentResponse.ok) {
        const currentFile = await currentResponse.json();
        if (!body.expectedSha || body.expectedSha !== currentFile.sha)
          return json({error:"Cloud data changed since it was loaded. Reload cloud data before syncing.",retryable:false},409);
        sha = currentFile.sha;
      } else if (currentResponse.status === 404) {
        if (body.expectedSha)
          return json({error:"The cloud data file was removed after it was loaded. Reload cloud data before syncing.",retryable:false},409);
      } else {
        return json({error:`GitHub lookup failed (${currentResponse.status})`,retryable:retryableStatus(currentResponse.status)},502);
      }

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
      let result={};try{result=await update.json()}catch{}
      if (update.status === 409)
        return json({error:"GitHub detected a file conflict. Reload cloud data and try again.",retryable:false},409);
      if (update.status === 422)
        return json({error:result.message || "GitHub rejected the file update.",retryable:false},400);
      if (!update.ok)
        return json({error:result.message || `GitHub write failed (${update.status})`,retryable:retryableStatus(update.status)},502);
      if (!result.commit?.sha || !result.content?.sha)
        return json({error:"GitHub did not confirm the file commit. Check the repository before retrying.",retryable:false},502);
      return json({ok:true, commit:result.commit.sha, sha:result.content.sha});
    } catch (error) {
      return json({error:error.message || "Unexpected server error",retryable:true},502);
    }
  }
};
