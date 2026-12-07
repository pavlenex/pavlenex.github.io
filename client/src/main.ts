import "./index.css";
import { CHARACTERS } from "./characters";
import { initGitHubActivity } from "./github-activity";
import { StudioSound } from "./sound";
import { StageRenderer } from "./stage-renderer";

const readStorage = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorage = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

// 1. Kanban Board Details Disclosure
const detailsToggle = document.getElementById("details-toggle");
const board = document.getElementById("board");
if (detailsToggle && board) {
  const details = board.querySelectorAll<HTMLElement>(".detail");

  detailsToggle.addEventListener("click", () => {
    const show = detailsToggle.getAttribute("aria-expanded") === "false";
    for (const el of details) el.hidden = !show;
    board.classList.toggle("is-expanded", show);
    detailsToggle.setAttribute("aria-expanded", String(show));
    detailsToggle.textContent = show ? "Hide details" : "Show details";
  });
}

// 2. Hero Character Stage
const heroSection = document.getElementById("play-mode");
const characterStage = document.getElementById("character-stage");
const characterCanvas = document.getElementById("character-canvas") as HTMLCanvasElement | null;
const characterNameEl = document.getElementById("character-name");
const characterLineEl = document.getElementById("character-line");
const characterStatus = document.getElementById("character-status");
const playSoundBtn = document.getElementById("play-sound");
const characterButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-character-index]"),
);

let stageRenderer: StageRenderer | null = null;

if (
  heroSection &&
  characterStage &&
  characterCanvas &&
  characterNameEl &&
  characterLineEl &&
  characterStatus &&
  playSoundBtn
) {
  const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const sound = new StudioSound();
  const renderer = new StageRenderer(characterCanvas, characterStage, reducedMotionQuery.matches);
  stageRenderer = renderer;

  let soundEnabled = false;
  let heroVisible = true;
  let heroPointerInside = false;

  const savedCharId = readStorage("pv-character");
  let currentIndex = Math.max(
    0,
    CHARACTERS.findIndex((c) => c.id === savedCharId),
  );

  const syncSoundUI = () => {
    playSoundBtn.setAttribute("aria-pressed", String(soundEnabled));
    playSoundBtn.setAttribute("aria-label", soundEnabled ? "Mute music" : "Play music");
    playSoundBtn.setAttribute("title", soundEnabled ? "Mute music" : "Play music");
  };

  const setSound = (enabled: boolean) => {
    soundEnabled = enabled;
    syncSoundUI();
    if (enabled) {
      void sound.start().then((ok) => {
        if (!ok) {
          soundEnabled = false;
          syncSoundUI();
        }
      });
    } else {
      sound.stop();
    }
  };

  const selectCharacter = (nextIndex: number, announce = true, animate = true, dirHint?: number) => {
    const total = CHARACTERS.length;
    const wrapped = ((nextIndex % total) + total) % total;
    const direction = dirHint ?? (nextIndex >= currentIndex ? 1 : -1);
    currentIndex = wrapped;
    const character = CHARACTERS[currentIndex];

    heroSection.dataset.character = character.id;
    characterNameEl.textContent = character.name;
    characterLineEl.textContent = character.line;
    characterStage.setAttribute("aria-label", character.actionLabel);

    for (const [idx, btn] of characterButtons.entries()) {
      if (idx === currentIndex) {
        btn.setAttribute("aria-current", "true");
      } else {
        btn.removeAttribute("aria-current");
      }
    }

    writeStorage("pv-character", character.id);
    void renderer.setCharacter(character.id, animate, direction);

    if (announce) {
      characterStatus.textContent = `${character.name}. ${character.line}`;
    }
  };

  const triggerCharacterAction = () => {
    const character = CHARACTERS[currentIndex];
    renderer.triggerSpecial();
    if (soundEnabled) {
      sound.playAccent();
    }
    characterStatus.textContent = character.actionAnnouncement;
  };

  const syncAnimationLoop = () => {
    if (!document.hidden && heroVisible && !reducedMotionQuery.matches) {
      renderer.start();
    } else {
      renderer.stop();
    }
  };

  syncSoundUI();
  selectCharacter(currentIndex, false, false, 1);
  renderer.preloadAll();
  syncAnimationLoop();

  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          heroVisible = entry.isIntersecting;
          syncAnimationLoop();
        }
      },
      { rootMargin: "120px 0px" },
    );
    io.observe(heroSection);
  }

  playSoundBtn.addEventListener("click", () => setSound(!soundEnabled));

  for (const btn of characterButtons) {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.characterIndex);
      if (Number.isInteger(idx) && idx !== currentIndex) {
        selectCharacter(idx, true, true, idx > currentIndex ? 1 : -1);
      } else if (idx === currentIndex) {
        triggerCharacterAction();
      }
    });
  }

  heroSection.addEventListener("pointerenter", () => {
    heroPointerInside = true;
  });

  heroSection.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch") return;
      heroPointerInside = true;
      const rect = characterStage.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const nx = (event.clientX - (rect.left + rect.width * 0.5)) / (rect.width * 0.5);
      const ny = (event.clientY - (rect.top + rect.height * 0.5)) / (rect.height * 0.5);
      renderer.setPointer(nx, ny);
    },
    { passive: true },
  );

  heroSection.addEventListener("pointerleave", () => {
    heroPointerInside = false;
    renderer.resetPointer();
    renderer.setHovered(false);
    renderer.setPressed(false);
  });

  let swipePointer: number | null = null;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeTravel = 0;
  let suppressStageClick = false;

  characterStage.addEventListener("pointerenter", (event) => {
    if (event.pointerType !== "touch") {
      renderer.setHovered(true);
    }
  });

  characterStage.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") {
      renderer.setHovered(false);
      if (swipePointer === null) renderer.setPressed(false);
    }
  });

  characterStage.addEventListener("focus", () => renderer.setHovered(true));
  characterStage.addEventListener("blur", () => {
    renderer.setHovered(false);
    renderer.setPressed(false);
  });

  characterStage.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    renderer.setPressed(true);

    if (event.pointerType !== "mouse") {
      swipePointer = event.pointerId;
      swipeStartX = event.clientX;
      swipeStartY = event.clientY;
      swipeTravel = 0;
      characterStage.setPointerCapture(event.pointerId);
    }
  });

  window.addEventListener("pointerup", () => {
    renderer.setPressed(false);
  });

  characterStage.addEventListener("pointermove", (event) => {
    if (event.pointerId !== swipePointer) return;
    swipeTravel = Math.max(
      swipeTravel,
      Math.hypot(event.clientX - swipeStartX, event.clientY - swipeStartY),
    );
    if (swipeTravel > 18) {
      renderer.setPressed(false);
    }
  });

  characterStage.addEventListener("pointerup", (event) => {
    renderer.setPressed(false);
    if (event.pointerId !== swipePointer) return;
    const dx = event.clientX - swipeStartX;
    const dy = event.clientY - swipeStartY;
    swipePointer = null;
    if (characterStage.hasPointerCapture(event.pointerId)) {
      characterStage.releasePointerCapture(event.pointerId);
    }
    if (swipeTravel > 10) {
      suppressStageClick = true;
      window.setTimeout(() => {
        suppressStageClick = false;
      }, 80);
    }
    if (Math.abs(dx) > 38 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      const step = dx < 0 ? 1 : -1;
      selectCharacter(currentIndex + step, true, true, step);
    }
  });

  characterStage.addEventListener("pointercancel", (event) => {
    renderer.setPressed(false);
    swipePointer = null;
    if (characterStage.hasPointerCapture(event.pointerId)) {
      characterStage.releasePointerCapture(event.pointerId);
    }
  });

  characterStage.addEventListener("keydown", (event) => {
    if (event.key === " " || event.key === "Enter") {
      renderer.setPressed(true);
    }
  });

  characterStage.addEventListener("keyup", (event) => {
    if (event.key === " " || event.key === "Enter") {
      renderer.setPressed(false);
    }
  });

  characterStage.addEventListener("click", () => {
    if (suppressStageClick) {
      suppressStageClick = false;
      return;
    }
    triggerCharacterAction();
  });

  document.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const active = document.activeElement;
    const focusedInside = active ? heroSection.contains(active) : false;
    if (!heroPointerInside && !focusedInside) return;

    event.preventDefault();
    if (event.key === "ArrowLeft") {
      selectCharacter(currentIndex - 1, true, true, -1);
    } else {
      selectCharacter(currentIndex + 1, true, true, 1);
    }
  });

  reducedMotionQuery.addEventListener("change", () => {
    renderer.setReducedMotion(reducedMotionQuery.matches);
    syncAnimationLoop();
  });

  document.addEventListener("visibilitychange", () => {
    syncAnimationLoop();
    if (document.hidden) {
      sound.suspend();
    } else if (soundEnabled) {
      sound.resume();
    }
  });
}

// 3. Theme Toggle
const themeToggle = document.getElementById("theme-toggle");
if (themeToggle) {
  const syncThemeToggle = () => {
    const isDark = document.documentElement.classList.contains("dark");
    const label = isDark ? "Switch to light theme" : "Switch to dark theme";
    themeToggle.setAttribute("aria-pressed", String(isDark));
    themeToggle.setAttribute("aria-label", label);
    themeToggle.setAttribute("title", label);
  };

  syncThemeToggle();
  themeToggle.addEventListener("click", () => {
    const dark = document.documentElement.classList.toggle("dark");
    writeStorage("pv-theme", dark ? "dark" : "light");
    syncThemeToggle();
    stageRenderer?.setReducedMotion(matchMedia("(prefers-reduced-motion: reduce)").matches);
  });
}

// 4. GitHub Multi-Year Contributions & Pull Requests
void initGitHubActivity();
