(() => {
  const THEME_KEY = "marwans200-theme";
  const html = document.documentElement;
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === "light" || savedTheme === "dark") {
    html.setAttribute("data-theme", savedTheme);
  }

  const toggleBtn = document.getElementById("theme-toggle");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      const next = html.getAttribute("data-theme") === "light" ? "dark" : "light";
      html.setAttribute("data-theme", next);
      localStorage.setItem(THEME_KEY, next);
    });
  }

  // Known public repositories on github.com/marwans200 (fallback + metadata enrichment)
  const REPOS = [
    {
      name: "omniconvert",
      description: "Universal File Converter, Resizer, Compressor, Audio Extractor & Editor (Web Studio + Android App)",
      html_url: "https://github.com/marwans200/omniconvert",
      homepage: "https://marwans200.github.io/omniconvert/",
      language: "Kotlin",
      category: "audio",
      updated_at: "2026-12-13",
      stars: 0,
    },
    {
      name: "Stem-Scribe",
      description: "Local ML instrument separator and sheet music transcriber.",
      html_url: "https://github.com/marwans200/Stem-Scribe",
      language: "Python",
      category: "audio",
      updated_at: "2026-12-13",
      stars: 0,
    },
    {
      name: "Arduino-Drums",
      description: "A basic MIDI Drum using an Arduino Nano and piezoelectrics!",
      html_url: "https://github.com/marwans200/Arduino-Drums",
      language: "Python",
      category: "hardware",
      updated_at: "2026-09-06",
      stars: 0,
    },
    {
      name: "ESP32-LoRa-RC-Controller",
      description: "Remote control transmitter & receiver built with an ESP32, LoRa module, and ESP32Servo.",
      html_url: "https://github.com/marwans200/ESP32-LoRa-RC-Controller",
      language: "C++",
      category: "hardware",
      updated_at: "2024-05-07",
      stars: 0,
    },
    {
      name: "Arduino_Case_Fan_ARGB_Controller",
      description: "Custom ARGB LED controller for a PC case fan with LCD readout and serial desktop preset app.",
      html_url: "https://github.com/marwans200/Arduino_Case_Fan_ARGB_Controller",
      language: "C++",
      category: "hardware",
      updated_at: "2025-02-15",
      stars: 0,
    },
    {
      name: "OpenVR-Mar",
      description: "OpenVR driver and custom SteamVR integration experiments.",
      html_url: "https://github.com/marwans200/OpenVR-Mar",
      language: "OpenVR",
      category: "vr",
      updated_at: "2024-11-10",
      stars: 0,
    },
    {
      name: "AIVR-Face",
      description: "AI + VR facial shader and interactive character project.",
      html_url: "https://github.com/marwans200/AIVR-Face",
      language: "ShaderLab",
      category: "vr",
      updated_at: "2025-09-09",
      stars: 0,
    },
    {
      name: "VR-Interviewer-AI",
      description: "Interactive VR AI interviewer environment and shaders.",
      html_url: "https://github.com/marwans200/VR-Interviewer-AI",
      language: "ShaderLab",
      category: "vr",
      updated_at: "2025-08-10",
      stars: 0,
    },
    {
      name: "16-BIT-CPU-ASM2MC",
      description: "Custom assembler converting assembly into machine code for a 16-bit CPU built in Sebastian Lague's Digital Logic Sim.",
      html_url: "https://github.com/marwans200/16-BIT-CPU-ASM2MC",
      language: "TeX / ASM",
      category: "systems",
      updated_at: "2025-07-09",
      stars: 0,
    },
    {
      name: "pocketstudio-privacy",
      description: "Hosted privacy policy page for the Pocket Studio Android guitar pedalboard & amp app.",
      html_url: "https://github.com/marwans200/pocketstudio-privacy",
      homepage: "https://marwans200.github.io/pocketstudio-privacy/",
      language: "HTML",
      category: "audio",
      updated_at: "2026-11-14",
      stars: 0,
    },
    {
      name: "marwans200.github.io",
      description: "Personal GitHub Pages site and project showcase for @marwans200.",
      html_url: "https://github.com/marwans200/marwans200.github.io",
      homepage: "https://marwans200.github.io/",
      language: "HTML / JS",
      category: "systems",
      updated_at: "2026-12-13",
      stars: 0,
    },
  ];

  const CATEGORY_BY_REPO = Object.fromEntries(REPOS.map((r) => [r.name, r.category]));
  const FALLBACK_DESC = Object.fromEntries(REPOS.map((r) => [r.name, r.description]));
  const LIVE_PAGES = {
    omniconvert: "https://marwans200.github.io/omniconvert/",
    "pocketstudio-privacy": "https://marwans200.github.io/pocketstudio-privacy/",
    "marwans200.github.io": "https://marwans200.github.io/",
  };

  let activeFilter = "all";
  let repoList = [...REPOS];

  const grid = document.getElementById("repo-grid");
  const filterBtns = document.querySelectorAll(".filter-btn");

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString("en-US", { year: "numeric", month: "short" });
  }

  function renderRepos() {
    if (!grid) return;
    const items = activeFilter === "all"
      ? repoList
      : repoList.filter((r) => r.category === activeFilter);

    grid.innerHTML = items
      .map((repo) => {
        const lang = repo.language || "Repo";
        const desc = repo.description || "GitHub repository by marwans200.";
        const liveLink = repo.homepage
          ? `<a class="text-link mono" href="${escapeHtml(repo.homepage)}" target="_blank" rel="noopener">Live ↗</a>`
          : "";
        return `
          <article class="repo-card">
            <div class="repo-head">
              <a class="repo-title" href="${escapeHtml(repo.html_url)}" target="_blank" rel="noopener">${escapeHtml(repo.name)}</a>
              <span class="repo-lang">${escapeHtml(lang)}</span>
            </div>
            <p class="repo-desc">${escapeHtml(desc)}</p>
            <div class="repo-meta mono">
              <span>★ ${repo.stars ?? 0} · ${escapeHtml(formatDate(repo.updated_at))}</span>
              <span>${liveLink} <a class="text-link" href="${escapeHtml(repo.html_url)}" target="_blank" rel="noopener">Code ↗</a></span>
            </div>
          </article>
        `;
      })
      .join("");
  }

  filterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      filterBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = btn.dataset.filter || "all";
      renderRepos();
    });
  });

  renderRepos();

  // Hydrate live counts & metadata from GitHub REST API (silently falls back if offline/rate-limited)
  async function hydrateFromGitHub() {
    try {
      const [userRes, reposRes] = await Promise.all([
        fetch("https://api.github.com/users/marwans200"),
        fetch("https://api.github.com/users/marwans200/repos?sort=updated&per_page=100"),
      ]);
      if (userRes.ok) {
        const user = await userRes.json();
        const countEl = document.getElementById("gh-repo-count");
        if (countEl && typeof user.public_repos === "number") {
          countEl.textContent = String(user.public_repos);
        }
        const avatarEl = document.getElementById("gh-avatar");
        if (avatarEl && user.avatar_url) {
          avatarEl.src = user.avatar_url;
        }
      }
      if (reposRes.ok) {
        const ghRepos = await reposRes.json();
        if (Array.isArray(ghRepos) && ghRepos.length > 0) {
          repoList = ghRepos.map((r) => ({
            name: r.name,
            description: r.description || FALLBACK_DESC[r.name] || "Project repository on GitHub.",
            html_url: r.html_url,
            homepage: r.homepage || LIVE_PAGES[r.name] || "",
            language: r.language || (r.name === "OpenVR-Mar" ? "OpenVR" : "Code"),
            category: CATEGORY_BY_REPO[r.name] || "systems",
            updated_at: r.updated_at,
            stars: r.stargazers_count ?? 0,
          }));
          renderRepos();
        }
      }
    } catch {
      // Offline or rate-limited; static fallback already rendered
    }
  }

  hydrateFromGitHub();
})();
