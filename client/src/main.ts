import "./index.css";
import { CHARACTERS, type CharacterId } from "./characters";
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
  const label = document.getElementById("details-toggle-label");
  const glyph = detailsToggle.querySelector<HTMLElement>(".details-toggle-glyph");

  const setDetailsExpanded = (show: boolean) => {
    for (const el of details) el.hidden = !show;
    board.classList.toggle("is-expanded", show);
    detailsToggle.setAttribute("aria-expanded", String(show));
    if (label) label.textContent = show ? "Hide details" : "Show details";
    if (glyph) glyph.textContent = show ? "−" : "+";
  };

  detailsToggle.addEventListener("click", () => {
    const isExpanded = detailsToggle.getAttribute("aria-expanded") === "true";
    setDetailsExpanded(!isExpanded);
  });
}

// 2. Fun Mode — Berd-Inspired Character Studio
const playMode = document.getElementById("play-mode");
const siteShell = document.getElementById("site-shell");
const corporateToggle = document.getElementById("corporate-toggle");
const characterStage = document.getElementById("character-stage");
const characterCanvas = document.getElementById("character-canvas") as HTMLCanvasElement | null;
const characterPrev = document.getElementById("character-prev");
const characterNext = document.getElementById("character-next");
const characterIndexEl = document.getElementById("character-index");
const characterTraitEl = document.getElementById("character-trait");
const characterNameEl = document.getElementById("character-name");
const characterLineEl = document.getElementById("character-line");
const characterMoveLabel = document.getElementById("character-move-label");
const characterActionBtn = document.getElementById("character-action-btn");
const characterStatus = document.getElementById("character-status");
const playSoundBtn = document.getElementById("play-sound");
const playSoundLabel = document.getElementById("play-sound-label");
const characterButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-character-index]"),
);

let stageRenderer: StageRenderer | null = null;

if (
  playMode &&
  siteShell &&
  corporateToggle &&
  characterStage &&
  characterCanvas &&
  characterPrev &&
  characterNext &&
  characterIndexEl &&
  characterTraitEl &&
  characterNameEl &&
  characterLineEl &&
  characterMoveLabel &&
  characterActionBtn &&
  characterStatus &&
  playSoundBtn &&
  playSoundLabel
) {
  const reducedMotionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const sound = new StudioSound();
  const renderer = new StageRenderer(characterCanvas, reducedMotionQuery.matches);
  stageRenderer = renderer;

  const savedSound = readStorage("pv-play-sound");
  let soundEnabled = savedSound === null ? !reducedMotionQuery.matches : savedSound === "true";

  const legacyMap: Record<string, CharacterId> = {
    angler: "routary",
    compost: "apricot",
  };
  const rawSavedChar = readStorage("pv-character");
  const resolvedCharId = rawSavedChar ? (legacyMap[rawSavedChar] ?? rawSavedChar) : null;
  let currentIndex = Math.max(
    0,
    CHARACTERS.findIndex((c) => c.id === resolvedCharId),
  );

  const isCorporate = () => document.documentElement.classList.contains("corporate");
  const isFunMode = () => !isCorporate();

  const syncSoundUI = () => {
    playSoundBtn.setAttribute("aria-pressed", String(soundEnabled));
    playSoundLabel.textContent = soundEnabled ? "Sound on" : "Sound off";
  };

  const setSound = (enabled: boolean, persist = true) => {
    soundEnabled = enabled;
    syncSoundUI();
    if (persist) writeStorage("pv-play-sound", String(enabled));
    if (enabled) {
      if (isFunMode()) {
        void sound.start().then((ok) => {
          if (!ok && !sound.isRunning) {
            // Will unlock on next user gesture if autoplay was deferred
          }
        });
      }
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

    playMode.dataset.character = character.id;
    characterIndexEl.textContent = character.indexLabel;
    characterTraitEl.textContent = character.trait;
    characterNameEl.textContent = character.name;
    characterLineEl.textContent = character.line;
    characterMoveLabel.textContent = character.moveLabel;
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

    if (animate && soundEnabled && isFunMode()) {
      sound.playSwitchTick();
    }
    if (announce) {
      characterStatus.textContent = `${character.name}. ${character.line}`;
    }
  };

  const triggerCharacterAction = () => {
    const character = CHARACTERS[currentIndex];
    renderer.triggerSpecial();
    if (soundEnabled) {
      sound.playCharacterAccent(character.id);
    }
    characterStatus.textContent = character.actionAnnouncement;
  };

  const setFunMode = (funMode: boolean, persist = true) => {
    const corporate = !funMode;
    document.documentElement.classList.toggle("corporate", corporate);
    corporateToggle.setAttribute("aria-pressed", String(funMode));

    if (corporate) {
      playMode.setAttribute("inert", "");
      playMode.setAttribute("aria-hidden", "true");
      siteShell.removeAttribute("inert");
      siteShell.removeAttribute("aria-hidden");
      renderer.stop();
      sound.stop();
    } else {
      siteShell.setAttribute("inert", "");
      siteShell.setAttribute("aria-hidden", "true");
      playMode.removeAttribute("inert");
      playMode.removeAttribute("aria-hidden");
      void renderer.setCharacter(CHARACTERS[currentIndex].id, false, 1);
      renderer.preloadAll();
      if (!document.hidden && !reducedMotionQuery.matches) {
        renderer.start();
      }
      if (soundEnabled) {
        void sound.start();
      }
    }

    if (persist) {
      writeStorage("pv-corporate-mode", String(corporate));
    }
  };

  // Initial boot
  syncSoundUI();
  selectCharacter(currentIndex, false, false, 1);
  setFunMode(!isCorporate(), false);

  // Unlock WebAudio on first user gesture when Fun Mode starts active
  const unlockAudio = () => {
    if (!soundEnabled || isCorporate() || sound.isRunning) return;
    void sound.start();
  };
  document.addEventListener("pointerdown", unlockAudio, { capture: true, passive: true });
  document.addEventListener("keydown", unlockAudio, { capture: true });

  // Controls & Navigation
  corporateToggle.addEventListener("click", () => setFunMode(!isFunMode()));
  playSoundBtn.addEventListener("click", () => setSound(!soundEnabled));
  characterPrev.addEventListener("click", () => selectCharacter(currentIndex - 1, true, true, -1));
  characterNext.addEventListener("click", () => selectCharacter(currentIndex + 1, true, true, 1));
  characterActionBtn.addEventListener("click", () => triggerCharacterAction());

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

  // Smooth pointer look/lean tracking on stage
  playMode.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch") return;
      const rect = characterStage.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const nx = ((event.clientX - (rect.left + rect.width * 0.5)) / (rect.width * 0.5));
      const ny = ((event.clientY - (rect.top + rect.height * 0.5)) / (rect.height * 0.5));
      renderer.setPointer(nx, ny);
    },
    { passive: true },
  );

  playMode.addEventListener("pointerleave", () => renderer.resetPointer());

  // Stage click & touch swipe
  let swipePointer: number | null = null;
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeTravel = 0;
  let suppressStageClick = false;

  characterStage.addEventListener("click", () => {
    if (suppressStageClick) {
      suppressStageClick = false;
      return;
    }
    triggerCharacterAction();
  });

  characterStage.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.pointerType === "mouse") return;
    swipePointer = event.pointerId;
    swipeStartX = event.clientX;
    swipeStartY = event.clientY;
    swipeTravel = 0;
    characterStage.setPointerCapture(event.pointerId);
  });

  characterStage.addEventListener("pointermove", (event) => {
    if (event.pointerId !== swipePointer) return;
    swipeTravel = Math.max(
      swipeTravel,
      Math.hypot(event.clientX - swipeStartX, event.clientY - swipeStartY),
    );
  });

  characterStage.addEventListener("pointerup", (event) => {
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
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      const step = dx < 0 ? 1 : -1;
      selectCharacter(currentIndex + step, true, true, step);
    }
  });

  characterStage.addEventListener("pointercancel", (event) => {
    swipePointer = null;
    if (characterStage.hasPointerCapture(event.pointerId)) {
      characterStage.releasePointerCapture(event.pointerId);
    }
  });

  // Keyboard navigation in Fun Mode
  document.addEventListener("keydown", (event) => {
    if (isCorporate() || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      selectCharacter(currentIndex - 1, true, true, -1);
    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      selectCharacter(currentIndex + 1, true, true, 1);
    }
  });

  // Reduced motion listener
  reducedMotionQuery.addEventListener("change", () => {
    renderer.setReducedMotion(reducedMotionQuery.matches);
    if (reducedMotionQuery.matches) {
      renderer.stop();
    } else if (isFunMode() && !document.hidden) {
      renderer.start();
    }
  });

  // Pause rendering and audio when tab is hidden
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      renderer.stop();
      sound.suspend();
    } else if (isFunMode()) {
      if (!reducedMotionQuery.matches) renderer.start();
      if (soundEnabled) sound.resume();
    }
  });
}

// 3. Theme Toggle
const themeToggle = document.getElementById("theme-toggle");
if (themeToggle) {
  const syncThemeToggle = () => {
    themeToggle.setAttribute(
      "aria-pressed",
      String(document.documentElement.classList.contains("dark")),
    );
  };

  syncThemeToggle();
  themeToggle.addEventListener("click", () => {
    const dark = document.documentElement.classList.toggle("dark");
    writeStorage("pv-theme", dark ? "dark" : "light");
    syncThemeToggle();
    // Refresh static stage frame if reduced motion is active
    stageRenderer?.setReducedMotion(matchMedia("(prefers-reduced-motion: reduce)").matches);
  });
}
