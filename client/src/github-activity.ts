type DayTuple = [date: string, count: number, level: number];

type YearCalendar = {
  year: number;
  total: number;
  weeks: DayTuple[][];
};

type PullRequestItem = {
  title: string;
  url: string;
  number: number;
  repo: string;
  state: "open" | "merged" | "closed";
  date: string;
};

type GitHubPayload = {
  updatedAt: string;
  login: string;
  years: YearCalendar[];
  pullRequests: PullRequestItem[];
};

const SVG_NS = "http://www.w3.org/2000/svg";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const makeSvg = <K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] =>
  document.createElementNS(SVG_NS, tag);

function formatDayLabel(dateIso: string, count: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const monthName = MONTHS[(m || 1) - 1] ?? "";
  const noun = count === 1 ? "contribution" : "contributions";
  const prefix = count > 0 ? `${count.toLocaleString("en-US")} ${noun}` : "No contributions";
  return `${prefix} on ${monthName} ${d}, ${y}`;
}

function formatShortDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  const m = MONTHS[dt.getUTCMonth()] ?? "";
  const d = dt.getUTCDate();
  return `${m} ${d}`;
}

function createPrIcon(state: PullRequestItem["state"]): SVGSVGElement {
  const svg = makeSvg("svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("pr-icon", `pr-icon-${state}`);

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

export async function initGitHubActivity(): Promise<void> {
  const section = document.getElementById("activity-section");
  const summaryEl = document.getElementById("activity-summary");
  const yearsNav = document.getElementById("activity-years");
  const calendarHost = document.getElementById("activity-calendar");
  const listHost = document.getElementById("activity-list");

  if (!section || !summaryEl || !yearsNav || !calendarHost || !listHost) return;

  try {
    const res = await fetch("./github.json", { credentials: "same-origin" });
    if (!res.ok) {
      section.hidden = true;
      return;
    }
    const data = (await res.json()) as GitHubPayload;
    if (!Array.isArray(data.years) || data.years.length === 0) {
      section.hidden = true;
      return;
    }

    let activeYearIndex = 0;

    const getDefaultSummary = (cal: YearCalendar) => {
      const noun = cal.total === 1 ? "contribution" : "contributions";
      return `${cal.total.toLocaleString("en-US")} ${noun} in ${cal.year}`;
    };

    const renderCalendar = (index: number) => {
      activeYearIndex = index;
      const cal = data.years[activeYearIndex];
      if (!cal) return;

      const defaultSummary = getDefaultSummary(cal);
      summaryEl.textContent = defaultSummary;

      for (const [btnIdx, btn] of Array.from(yearsNav.querySelectorAll("button")).entries()) {
        btn.setAttribute("aria-pressed", String(btnIdx === activeYearIndex));
      }

      const cell = 9.5;
      const gap = 4.5;
      const step = cell + gap;
      const topOffset = 16;
      const numWeeks = Math.max(52, cal.weeks.length);
      const width = numWeeks * step - gap;
      const height = topOffset + 7 * step - gap;

      const svg = makeSvg("svg");
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", `${cal.year} GitHub contribution calendar: ${defaultSummary}`);
      svg.classList.add("contrib-svg");

      // Month headers across Jan..Dec
      let lastMonth = -1;
      let lastMonthX = -40;
      for (let w = 0; w < cal.weeks.length; w += 1) {
        const week = cal.weeks[w];
        if (!week || week.length === 0) continue;
        // Look for first day of week (or day 1 of a month inside this week)
        const firstOfMonth = week.find((d) => d[0].endsWith("-01")) ?? (w === 0 ? week[0] : null);
        if (!firstOfMonth) continue;
        const m = Number(firstOfMonth[0].slice(5, 7)) - 1;
        const x = w * step;
        if (m >= 0 && m < 12 && m !== lastMonth && x - lastMonthX >= 26) {
          const text = makeSvg("text");
          text.setAttribute("x", String(x));
          text.setAttribute("y", "11");
          text.classList.add("contrib-month");
          text.textContent = MONTHS[m];
          svg.append(text);
          lastMonth = m;
          lastMonthX = x;
        }
      }

      const cellsGroup = makeSvg("g");
      for (let w = 0; w < cal.weeks.length; w += 1) {
        const week = cal.weeks[w];
        for (const [date, count, rawLevel] of week) {
          const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
          const level = Math.max(0, Math.min(4, Number(rawLevel) || 0));
          const rect = makeSvg("rect");
          rect.setAttribute("x", String(w * step));
          rect.setAttribute("y", String(topOffset + dow * step));
          rect.setAttribute("width", String(cell));
          rect.setAttribute("height", String(cell));
          rect.setAttribute("rx", "2");
          rect.dataset.level = String(level);
          rect.classList.add("contrib-cell");

          const label = formatDayLabel(date, count);
          rect.addEventListener("pointerenter", () => {
            summaryEl.textContent = label;
          });
          cellsGroup.append(rect);
        }
      }

      svg.addEventListener("pointerleave", () => {
        summaryEl.textContent = defaultSummary;
      });

      svg.append(cellsGroup);
      calendarHost.replaceChildren(svg);
    };

    // Build Year Selector Pills
    yearsNav.replaceChildren();
    data.years.forEach((cal, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "year-pill";
      btn.textContent = String(cal.year);
      btn.setAttribute("aria-pressed", String(idx === 0));
      btn.addEventListener("click", () => {
        if (idx !== activeYearIndex) {
          renderCalendar(idx);
        }
      });
      yearsNav.append(btn);
    });

    renderCalendar(0);

    // Build Recent Pull Requests List
    listHost.replaceChildren();
    const validPrs = Array.isArray(data.pullRequests)
      ? data.pullRequests.filter(
          (pr) => typeof pr.url === "string" && pr.url.startsWith("https://github.com/"),
        )
      : [];

    for (const pr of validPrs) {
      const row = document.createElement("article");
      row.className = "pr-row";

      const left = document.createElement("div");
      left.className = "pr-main";

      const icon = createPrIcon(pr.state);

      const link = document.createElement("a");
      link.className = "pr-title";
      link.href = pr.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = pr.title;

      const repoSpan = document.createElement("span");
      repoSpan.className = "pr-repo";
      repoSpan.textContent = `${pr.repo} #${pr.number}`;

      left.append(icon, link, repoSpan);

      const dateSpan = document.createElement("span");
      dateSpan.className = "pr-date";
      dateSpan.textContent = formatShortDate(pr.date);

      row.append(left, dateSpan);
      listHost.append(row);
    }

    section.hidden = false;
    section.classList.add("is-ready");
  } catch {
    section.hidden = true;
  }
}
