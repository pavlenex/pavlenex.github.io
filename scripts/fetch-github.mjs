import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOGIN = "pavlenex";
const MAX_REPOS = 8;
const MAX_PRS_PER_BUCKET = 10;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, "../client/public/github.json");

function rankRepositories(repoStatsMap) {
  const entries = Array.from(repoStatsMap.values()).filter(
    (r) =>
      r.repo &&
      r.repo.includes("/") &&
      !r.repo.toLowerCase().startsWith(`${LOGIN.toLowerCase()}/`),
  );

  // Score combines contribution volume (log-scaled) + recency so both flagship
  // multi-year projects (BTCPay, Stratum V2, Bitcoin Design) and active current repos surface.
  const now = Date.now();
  for (const entry of entries) {
    const ageDays = Math.max(
      0,
      (now - new Date(entry.lastActiveAt || 0).getTime()) / (1000 * 60 * 60 * 24),
    );
    const recencyBoost = Math.max(0, 18 - Math.log2(ageDays + 2) * 2.1);
    const volumeScore = Math.log2((entry.count || 1) + 1) * 6.5;
    entry.score = volumeScore + recencyBoost;
  }

  entries.sort((a, b) => b.score - a.score || b.count - a.count);

  return entries.slice(0, MAX_REPOS).map(({ repo }) => ({
    repo,
    url: `https://github.com/${repo}/pulls?q=is%3Apr+author%3A${LOGIN}`,
  }));
}

function dedupeAndSortPrs(items) {
  const seen = new Set();
  const unique = [];
  for (const pr of items) {
    if (!pr || typeof pr.url !== "string" || !pr.url.startsWith("https://github.com/")) continue;
    if (seen.has(pr.url)) continue;
    if (pr.state !== "open" && pr.state !== "merged") continue;
    seen.add(pr.url);
    unique.push(pr);
  }
  unique.sort((a, b) => String(b.sortDate || "").localeCompare(String(a.sortDate || "")));
  return unique.map(({ title, url, number, repo, state }) => ({
    title,
    url,
    number,
    repo,
    state,
  }));
}

async function graphql(token, query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "pavlenex-portfolio-fetcher",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    throw new Error(`GraphQL HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  return json.data;
}

const PR_FIELDS = `
  ... on PullRequest {
    title
    url
    number
    state
    merged
    createdAt
    mergedAt
    updatedAt
    repository {
      nameWithOwner
      isPrivate
    }
  }
`;

async function fetchViaGraphQL(token) {
  const query = `
    query($login: String!) {
      openPrs: search(
        query: "author:${LOGIN} type:pr is:public is:open sort:created-desc"
        type: ISSUE
        first: ${MAX_PRS_PER_BUCKET}
      ) {
        nodes { ${PR_FIELDS} }
      }
      mergedPrs: search(
        query: "author:${LOGIN} type:pr is:public is:merged sort:updated-desc"
        type: ISSUE
        first: ${MAX_PRS_PER_BUCKET}
      ) {
        nodes { ${PR_FIELDS} }
      }
      historyPrs: search(
        query: "author:${LOGIN} type:pr is:public -user:${LOGIN} sort:updated-desc"
        type: ISSUE
        first: 100
      ) {
        nodes {
          ... on PullRequest {
            updatedAt
            createdAt
            repository {
              nameWithOwner
              isPrivate
            }
          }
        }
      }
      popularPrs: search(
        query: "author:${LOGIN} type:pr is:public -user:${LOGIN} sort:comments-desc"
        type: ISSUE
        first: 100
      ) {
        nodes {
          ... on PullRequest {
            updatedAt
            createdAt
            repository {
              nameWithOwner
              isPrivate
            }
          }
        }
      }
      user(login: $login) {
        repositoriesContributedTo(
          first: 40
          privacy: PUBLIC
          includeUserRepositories: false
          contributionTypes: [COMMIT, PULL_REQUEST]
          orderBy: { field: PUSHED_AT, direction: DESC }
        ) {
          nodes {
            nameWithOwner
            pushedAt
          }
        }
      }
    }
  `;

  const data = await graphql(token, query, { login: LOGIN });

  const mapNode = (pr) => {
    if (!pr || pr.repository?.isPrivate) return null;
    const isMerged = Boolean(pr.merged);
    const state = isMerged ? "merged" : String(pr.state).toLowerCase() === "open" ? "open" : "closed";
    return {
      title: pr.title,
      url: pr.url,
      number: pr.number,
      repo: pr.repository?.nameWithOwner ?? "",
      state,
      sortDate: pr.mergedAt || pr.createdAt || pr.updatedAt || "",
    };
  };

  const pullRequests = dedupeAndSortPrs([
    ...(data.openPrs?.nodes ?? []).map(mapNode),
    ...(data.mergedPrs?.nodes ?? []).map(mapNode),
  ]);

  const repoStats = new Map();
  const recordRepo = (repo, activeAt, weight = 1) => {
    if (!repo) return;
    const prev = repoStats.get(repo) ?? { repo, count: 0, lastActiveAt: "" };
    prev.count += weight;
    if (activeAt && activeAt > prev.lastActiveAt) prev.lastActiveAt = activeAt;
    repoStats.set(repo, prev);
  };

  for (const node of data.user?.repositoriesContributedTo?.nodes ?? []) {
    if (node?.nameWithOwner) recordRepo(node.nameWithOwner, node.pushedAt || "", 2);
  }
  const seenHistory = new Set();
  for (const node of [...(data.historyPrs?.nodes ?? []), ...(data.popularPrs?.nodes ?? [])]) {
    if (!node || node.repository?.isPrivate) continue;
    const key = `${node.repository?.nameWithOwner}:${node.createdAt}`;
    if (seenHistory.has(key)) continue;
    seenHistory.add(key);
    recordRepo(node.repository?.nameWithOwner, node.updatedAt || node.createdAt || "", 1);
  }

  return {
    updatedAt: new Date().toISOString(),
    login: LOGIN,
    pullRequests,
    repositories: rankRepositories(repoStats),
  };
}

async function fetchRestSearch(q, sort = "updated", perPage = 30) {
  const url = `https://api.github.com/search/issues?q=${encodeURIComponent(q)}&sort=${sort}&order=desc&per_page=${perPage}`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "pavlenex-portfolio-fetcher",
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) {
    throw new Error(`REST search HTTP ${res.status} for "${q}"`);
  }
  return {
    json: await res.json(),
    serverDate: res.headers.get("date"),
  };
}

async function fetchViaPublicEndpoints() {
  const [openRes, mergedRes, recentHistoryRes, commentedHistoryRes] = await Promise.all([
    fetchRestSearch(`author:${LOGIN} type:pr is:public is:open`, "created", MAX_PRS_PER_BUCKET),
    fetchRestSearch(`author:${LOGIN} type:pr is:public is:merged`, "updated", MAX_PRS_PER_BUCKET),
    fetchRestSearch(`author:${LOGIN} type:pr is:public -user:${LOGIN}`, "updated", 100),
    fetchRestSearch(`author:${LOGIN} type:pr is:public -user:${LOGIN}`, "comments", 100),
  ]);

  const mapRestPr = (item, forcedState) => {
    const repo = String(item.repository_url ?? "").replace("https://api.github.com/repos/", "");
    const isMerged = forcedState === "merged" || Boolean(item.pull_request?.merged_at);
    const state = isMerged ? "merged" : item.state === "open" ? "open" : "closed";
    return {
      title: item.title,
      url: item.html_url,
      number: item.number,
      repo,
      state,
      sortDate: item.pull_request?.merged_at || item.created_at || item.updated_at || "",
    };
  };

  const pullRequests = dedupeAndSortPrs([
    ...(openRes.json.items ?? []).map((i) => mapRestPr(i, "open")),
    ...(mergedRes.json.items ?? []).map((i) => mapRestPr(i, "merged")),
  ]);

  const repoStats = new Map();
  const seenPrIds = new Set();
  const allHistoryItems = [
    ...(openRes.json.items ?? []),
    ...(mergedRes.json.items ?? []),
    ...(recentHistoryRes.json.items ?? []),
    ...(commentedHistoryRes.json.items ?? []),
  ];

  for (const item of allHistoryItems) {
    if (!item || seenPrIds.has(item.id)) continue;
    seenPrIds.add(item.id);
    const repo = String(item.repository_url ?? "").replace("https://api.github.com/repos/", "");
    if (!repo) continue;
    const prev = repoStats.get(repo) ?? { repo, count: 0, lastActiveAt: "" };
    prev.count += 1;
    const activeAt = item.updated_at || item.created_at || "";
    if (activeAt > prev.lastActiveAt) prev.lastActiveAt = activeAt;
    repoStats.set(repo, prev);
  }

  const serverDate = openRes.serverDate;
  return {
    updatedAt: serverDate ? new Date(serverDate).toISOString() : new Date().toISOString(),
    login: LOGIN,
    pullRequests,
    repositories: rankRepositories(repoStats),
  };
}

async function main() {
  const token = process.env.GH_READ_TOKEN || process.env.GITHUB_TOKEN || "";
  let payload;
  if (token) {
    console.log("Fetching open-source PRs and repositories via GraphQL API...");
    payload = await fetchViaGraphQL(token);
  } else {
    console.log("No GITHUB_TOKEN set; fetching open-source PRs and repositories via public REST API...");
    payload = await fetchViaPublicEndpoints();
  }

  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });

  try {
    const existingRaw = await fs.readFile(OUT_PATH, "utf8");
    const existing = JSON.parse(existingRaw);
    const prevComparable = JSON.stringify({
      pullRequests: existing.pullRequests,
      repositories: existing.repositories,
    });
    const nextComparable = JSON.stringify({
      pullRequests: payload.pullRequests,
      repositories: payload.repositories,
    });
    if (prevComparable === nextComparable) {
      console.log("GitHub open-source snapshot unchanged; skipping write.");
      return;
    }
  } catch {
    // Proceed to write
  }

  await fs.writeFile(OUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(
    `Saved ${OUT_PATH} (${payload.pullRequests.length} PRs, ${payload.repositories.length} repos: ${payload.repositories.map((r) => r.repo).join(", ")})`,
  );
}

main().catch((err) => {
  console.error("Failed to fetch GitHub open-source data:", err);
  process.exitCode = 1;
});
