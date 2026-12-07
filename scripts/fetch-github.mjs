import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOGIN = "pavlenex";
const MAX_PRS = 5;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, "../client/public/github.json");

const LEVEL_MAP = {
  NONE: 0,
  FIRST_QUARTILE: 1,
  SECOND_QUARTILE: 2,
  THIRD_QUARTILE: 3,
  FOURTH_QUARTILE: 4,
};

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

async function fetchViaGraphQL(token) {
  const yearsData = await graphql(
    token,
    `query($login: String!) {
      user(login: $login) {
        contributionsCollection {
          contributionYears
        }
      }
    }`,
    { login: LOGIN },
  );

  const allYears = (yearsData?.user?.contributionsCollection?.contributionYears ?? [])
    .slice()
    .sort((a, b) => b - a);

  if (allYears.length === 0) {
    throw new Error("No contribution years returned from GraphQL");
  }

  const yearFragments = allYears
    .map(
      (y) => `
      y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
              contributionLevel
            }
          }
        }
      }`,
    )
    .join("\n");

  const fullQuery = `
    query($login: String!) {
      user(login: $login) {
        ${yearFragments}
      }
      search(query: "author:${LOGIN} type:pr is:public sort:updated-desc", type: ISSUE, first: 12) {
        nodes {
          ... on PullRequest {
            title
            url
            number
            state
            merged
            createdAt
            updatedAt
            repository {
              nameWithOwner
            }
          }
        }
      }
    }
  `;

  const data = await graphql(token, fullQuery, { login: LOGIN });

  const years = allYears.map((year) => {
    const cal = data.user[`y${year}`].contributionCalendar;
    const weeks = cal.weeks.map((w) =>
      w.contributionDays.map((d) => [
        d.date,
        d.contributionCount,
        LEVEL_MAP[d.contributionLevel] ?? 0,
      ]),
    );
    return {
      year,
      total: cal.totalContributions,
      weeks,
    };
  });

  const prs = (data.search?.nodes ?? [])
    .filter((n) => n && typeof n.url === "string" && n.url.startsWith("https://github.com/"))
    .slice(0, MAX_PRS)
    .map((pr) => ({
      title: pr.title,
      url: pr.url,
      number: pr.number,
      repo: pr.repository?.nameWithOwner ?? "",
      state: pr.merged ? "merged" : String(pr.state).toLowerCase() === "open" ? "open" : "closed",
      date: pr.updatedAt || pr.createdAt,
    }));

  return {
    updatedAt: new Date().toISOString(),
    login: LOGIN,
    years,
    pullRequests: prs,
  };
}

async function fetchPublicYearHtml(year) {
  const url = `https://github.com/users/${LOGIN}/contributions?from=${year}-01-01&to=${year}-12-31`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": "pavlenex-portfolio-fetcher",
      Accept: "text/html",
    },
  });
  if (!res.ok) throw new Error(`Failed public calendar ${year}: ${res.status}`);
  const html = await res.text();

  // Extract total heading e.g. "1,234 contributions in 2025"
  const totalMatch = html.match(/([\d,]+)\s+contributions?\s+in\s+/i);
  let parsedTotal = totalMatch ? Number(totalMatch[1].replaceAll(",", "")) : 0;

  // Extract tooltip counts by cell id if present
  const countById = new Map();
  const tipRegex = /for="([^"]+)"[^>]*>([^<]+)<\/tool-tip>/g;
  let tm;
  while ((tm = tipRegex.exec(html)) !== null) {
    const text = tm[2].trim();
    const numMatch = text.match(/^([\d,]+)\s+contribution/i);
    countById.set(tm[1], numMatch ? Number(numMatch[1].replaceAll(",", "")) : 0);
  }

  // Extract <td ... data-date="YYYY-MM-DD" ... data-level="0..4">
  const days = [];
  const cellRegex = /<td\b([^>]*data-date="\d{4}-\d{2}-\d{2}"[^>]*)>/g;
  let cm;
  while ((cm = cellRegex.exec(html)) !== null) {
    const attrs = cm[1];
    const dateMatch = attrs.match(/data-date="(\d{4}-\d{2}-\d{2})"/);
    const levelMatch = attrs.match(/data-level="(\d)"/);
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    if (!dateMatch) continue;
    const date = dateMatch[1];
    const level = levelMatch ? Number(levelMatch[1]) : 0;
    const id = idMatch ? idMatch[1] : "";
    const count = countById.has(id) ? countById.get(id) : level;
    days.push({ date, count, level });
  }

  days.sort((a, b) => a.date.localeCompare(b.date));

  if (!totalMatch) {
    parsedTotal = days.reduce((acc, d) => acc + d.count, 0);
  }

  // Group into Sunday..Saturday weeks matching GraphQL contributionCalendar.weeks
  const weeks = [];
  let currentWeek = [];
  for (const d of days) {
    const dow = new Date(`${d.date}T00:00:00Z`).getUTCDay();
    if (dow === 0 && currentWeek.length > 0) {
      weeks.push(currentWeek);
      currentWeek = [];
    }
    currentWeek.push([d.date, d.count, d.level]);
  }
  if (currentWeek.length > 0) weeks.push(currentWeek);

  return { year, total: parsedTotal, weeks };
}

async function fetchViaPublicEndpoints() {
  const currentYear = new Date().getUTCFullYear();
  // Note: system clock in dev or real UTC year—check GitHub's Date header first!
  const probe = await fetch(`https://api.github.com/users/${LOGIN}`, {
    headers: { "User-Agent": "pavlenex-portfolio-fetcher" },
  });
  const serverDateHeader = probe.headers.get("date");
  const realYear = serverDateHeader ? new Date(serverDateHeader).getUTCFullYear() : currentYear;
  const userProfile = probe.ok ? await probe.json() : null;
  const createdYear = userProfile?.created_at
    ? new Date(userProfile.created_at).getUTCFullYear()
    : 2017;

  const targetYears = [];
  for (let y = realYear; y >= createdYear; y -= 1) {
    targetYears.push(y);
  }

  const years = [];
  for (const y of targetYears) {
    const cal = await fetchPublicYearHtml(y);
    if (cal.weeks.length > 0) {
      years.push(cal);
    }
  }

  const prRes = await fetch(
    `https://api.github.com/search/issues?q=author:${LOGIN}+type:pr+is:public&sort=updated&order=desc&per_page=${MAX_PRS}`,
    {
      headers: {
        "User-Agent": "pavlenex-portfolio-fetcher",
        Accept: "application/vnd.github+json",
      },
    },
  );
  if (!prRes.ok) throw new Error(`REST PR search HTTP ${prRes.status}`);
  const prJson = await prRes.json();

  const pullRequests = (prJson.items ?? [])
    .filter((item) => typeof item.html_url === "string" && item.html_url.startsWith("https://github.com/"))
    .slice(0, MAX_PRS)
    .map((item) => {
      const repoUrl = String(item.repository_url ?? "");
      const repo = repoUrl.replace("https://api.github.com/repos/", "");
      const isMerged = Boolean(item.pull_request?.merged_at);
      const state = isMerged ? "merged" : item.state === "open" ? "open" : "closed";
      return {
        title: item.title,
        url: item.html_url,
        number: item.number,
        repo,
        state,
        date: item.updated_at || item.created_at,
      };
    });

  return {
    updatedAt: serverDateHeader ? new Date(serverDateHeader).toISOString() : new Date().toISOString(),
    login: LOGIN,
    years,
    pullRequests,
  };
}

async function main() {
  const token = process.env.GH_READ_TOKEN || process.env.GITHUB_TOKEN || "";
  let payload;
  if (token) {
    console.log("Fetching GitHub activity via GraphQL API...");
    payload = await fetchViaGraphQL(token);
  } else {
    console.log("No GITHUB_TOKEN set; fetching public GitHub profile calendars & PRs...");
    payload = await fetchViaPublicEndpoints();
  }

  await fs.mkdir(path.dirname(OUT_PATH), { recursive: true });

  try {
    const existingRaw = await fs.readFile(OUT_PATH, "utf8");
    const existing = JSON.parse(existingRaw);
    const prevComparable = JSON.stringify({ years: existing.years, pullRequests: existing.pullRequests });
    const nextComparable = JSON.stringify({ years: payload.years, pullRequests: payload.pullRequests });
    if (prevComparable === nextComparable) {
      console.log("GitHub activity unchanged; skipping write.");
      return;
    }
  } catch {
    // File does not exist yet or is unreadable; proceed to write
  }

  await fs.writeFile(OUT_PATH, `${JSON.stringify(payload)}\n`, "utf8");
  console.log(
    `Saved ${OUT_PATH} (${payload.years.length} years: ${payload.years.map((y) => `${y.year}=${y.total}`).join(", ")}; ${payload.pullRequests.length} PRs)`,
  );
}

main().catch((err) => {
  console.error("Failed to fetch GitHub data:", err);
  process.exitCode = 1;
});
