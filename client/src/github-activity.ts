type PullRequestState = "open" | "merged";
type FilterMode = "all" | PullRequestState;

type PullRequestItem = {
  title: string;
  url: string;
  number: number;
  repo: string;
  state: PullRequestState;
};

type RepositoryItem = {
  repo: string;
  url: string;
};

type GitHubPayload = {
  updatedAt: string;
  login: string;
  pullRequests: PullRequestItem[];
  repositories: RepositoryItem[];
};

const SVG_NS = "http://www.w3.org/2000/svg";
const VISIBLE_PR_COUNT = 6;

const makeSvg = <K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] =>
  document.createElementNS(SVG_NS, tag);

function createPrIcon(state: PullRequestState): SVGSVGElement {
  const svg = makeSvg("svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("pr-icon");

  const path = makeSvg("path");
  if (state === "merged") {
    path.setAttribute(
      "d",
      "M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z",
    );
  } else {
    path.setAttribute(
      "d",
      "M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z",
    );
  }
  svg.append(path);
  return svg;
}

const isSafeGitHubUrl = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("https://github.com/");

export async function initGitHubActivity(): Promise<void> {
  const section = document.getElementById("oss-section");
  const prListHost = document.getElementById("oss-pr-list");
  const repoListHost = document.getElementById("oss-repo-list");
  const filtersHost = document.getElementById("oss-filters");

  if (!section || !prListHost || !repoListHost || !filtersHost) return;

  try {
    const res = await fetch("./github.json", { credentials: "same-origin" });
    if (!res.ok) {
      section.hidden = true;
      return;
    }

    const data = (await res.json()) as GitHubPayload;
    const validPrs = Array.isArray(data.pullRequests)
      ? data.pullRequests.filter(
          (pr): pr is PullRequestItem =>
            isSafeGitHubUrl(pr?.url) && (pr.state === "open" || pr.state === "merged"),
        )
      : [];

    const validRepos = Array.isArray(data.repositories)
      ? data.repositories.filter(
          (item): item is RepositoryItem =>
            isSafeGitHubUrl(item?.url) && typeof item.repo === "string" && item.repo.includes("/"),
        )
      : [];

    if (validPrs.length === 0 && validRepos.length === 0) {
      section.hidden = true;
      return;
    }

    let currentFilter: FilterMode = "all";
    const filterButtons = Array.from(
      filtersHost.querySelectorAll<HTMLButtonElement>("[data-filter]"),
    );

    const renderPrs = (filter: FilterMode) => {
      currentFilter = filter;
      for (const btn of filterButtons) {
        btn.setAttribute("aria-pressed", String(btn.dataset.filter === currentFilter));
      }

      const filtered =
        currentFilter === "all"
          ? validPrs
          : validPrs.filter((pr) => pr.state === currentFilter);

      const slice = filtered.slice(0, VISIBLE_PR_COUNT);
      prListHost.replaceChildren();

      for (const pr of slice) {
        const row = document.createElement("article");
        row.className = "pr-row";

        const icon = createPrIcon(pr.state);

        const body = document.createElement("div");
        body.className = "pr-body";

        const link = document.createElement("a");
        link.className = "pr-title";
        link.href = pr.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = pr.title;

        const meta = document.createElement("p");
        meta.className = "pr-meta";

        const repoSpan = document.createElement("span");
        repoSpan.className = "pr-repo";
        repoSpan.textContent = `${pr.repo} #${pr.number}`;

        const sepSpan = document.createElement("span");
        sepSpan.className = "pr-dot";
        sepSpan.setAttribute("aria-hidden", "true");
        sepSpan.textContent = " · ";

        const stateSpan = document.createElement("span");
        stateSpan.className = "pr-state";
        stateSpan.textContent = pr.state === "merged" ? "Merged" : "Open";

        meta.append(repoSpan, sepSpan, stateSpan);
        body.append(link, meta);
        row.append(icon, body);
        prListHost.append(row);
      }
    };

    for (const btn of filterButtons) {
      btn.addEventListener("click", () => {
        const next = btn.dataset.filter as FilterMode | undefined;
        if (next && next !== currentFilter) {
          renderPrs(next);
        }
      });
    }

    renderPrs("all");

    repoListHost.replaceChildren();
    for (const item of validRepos) {
      const slashIndex = item.repo.indexOf("/");
      const owner = item.repo.slice(0, slashIndex);
      const name = item.repo.slice(slashIndex + 1);

      const li = document.createElement("li");
      li.className = "repo-item";

      const a = document.createElement("a");
      a.className = "repo-link";
      a.href = item.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";

      const textWrap = document.createElement("span");
      textWrap.className = "repo-text";

      const ownerSpan = document.createElement("span");
      ownerSpan.className = "repo-owner";
      ownerSpan.textContent = owner;

      const slashSpan = document.createElement("span");
      slashSpan.className = "repo-slash";
      slashSpan.textContent = " / ";

      const nameSpan = document.createElement("span");
      nameSpan.className = "repo-name";
      nameSpan.textContent = name;

      const arrowSpan = document.createElement("span");
      arrowSpan.className = "repo-arrow";
      arrowSpan.setAttribute("aria-hidden", "true");
      arrowSpan.textContent = "↗";

      textWrap.append(ownerSpan, slashSpan, nameSpan);
      a.append(textWrap, arrowSpan);
      li.append(a);
      repoListHost.append(li);
    }

    section.hidden = false;
    section.classList.add("is-ready");
  } catch {
    section.hidden = true;
  }
}
