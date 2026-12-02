const state = {
  selectedDate: "",
  events: [],
  selectedIds: new Set(),
  taxonomy: { category_groups: [], directions: [] },
  categoryLookup: {},
  directionLookup: {},
  selectedEventId: null,
  drawerEventId: null,
  audioMode: "desensitized",
  drawerAudioMode: "desensitized",
  waveformData: null,
  drawerWaveformData: null,
  playheadRatio: 0,
  drawerPlayheadRatio: 0,
  overview: null,
  activeTab: "overview",
  toastTimer: null,
};

let vaultABPlayer = null;
let drawerABPlayer = null;

function formatClock(sec) {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(Math.floor(s % 60)).padStart(2, "0");
  return `${mm}:${ss}`;
}

function calcTriggerOffsetSec(ev) {
  if (!ev || !ev.raw_evidence) return 0;
  const tStart = new Date(ev.raw_evidence.start_time).getTime();
  const tTrig = new Date(ev.raw_evidence.trigger_time).getTime();
  const dur = ev.algo_metrics ? Number(ev.algo_metrics.duration_sec) || 0 : 0;
  if (Number.isNaN(tStart) || Number.isNaN(tTrig)) return 0;
  return Math.max(0, Math.min(dur || 9999, (tTrig - tStart) / 1000));
}

function createSeamlessABPlayer(cfg) {
  const tracks = {
    desensitized: $(cfg.desensTrackId),
    raw: $(cfg.rawTrackId),
  };
  const playBtn = $(cfg.playBtnId);
  const scrubber = $(cfg.scrubberId);
  const timeEl = $(cfg.timeId);
  const jumpBtn = $(cfg.jumpBtnId);
  const speedBtn = $(cfg.speedBtnId);
  const desensBtn = $(cfg.desensBtnId);
  const rawBtn = $(cfg.rawBtnId);
  const hintEl = $(cfg.hintId);
  const canvas = $(cfg.canvasId);

  const SPEEDS = [1.0, 1.5, 2.0];
  let speedIdx = 0;
  let activeMode = "desensitized";
  let currentEventId = null;
  let loadedForEvent = { desensitized: null, raw: null };
  let durationSec = 0;
  let triggerOffsetSec = 0;
  let currentSec = 0;
  let pendingSwitchId = 0;
  let isScrubbing = false;

  const getActiveTrack = () => tracks[activeMode];

  const getEffectiveDuration = () => {
    const tr = getActiveTrack();
    if (tr.duration && Number.isFinite(tr.duration) && tr.duration > 0) return tr.duration;
    const wf = cfg.getWf();
    if (wf && wf.duration_sec > 0) return wf.duration_sec;
    return durationSec;
  };

  const renderTransport = () => {
    const tr = getActiveTrack();
    const dur = getEffectiveDuration();
    const t = Number.isFinite(tr.currentTime) && tr.readyState >= 1 ? tr.currentTime : currentSec;
    currentSec = t;
    const ratio = dur > 0 ? Math.max(0, Math.min(1, t / dur)) : 0;
    if (!isScrubbing) scrubber.value = String(Math.round(ratio * 1000));
    timeEl.textContent = `${formatClock(t)} / ${formatClock(dur)}`;
    playBtn.textContent = tr.paused ? "▶" : "❚❚";
    cfg.setRatio(ratio);
    const wf = cfg.getWf();
    if (wf) drawWaveform(cfg.canvasId, wf, ratio);
  };

  const updateModeButtons = (mode, loadingNote = "") => {
    desensBtn.className = "mini-seg-btn" + (mode === "desensitized" ? " active" : "");
    rawBtn.className = "mini-seg-btn" + (mode === "raw" ? " active warn-active" : "");
    if (loadingNote) {
      hintEl.textContent = loadingNote;
      return;
    }
    hintEl.textContent =
      mode === "raw"
        ? cfg.rawHint
        : cfg.desensHint;
  };

  const buildUrl = (eventId, mode) => {
    const q = mode === "raw" ? "mode=raw" : "mode=desensitized&normalize=true&enhance_bass=true";
    return `/api/events/${encodeURIComponent(eventId)}/audio?${q}`;
  };

  const pauseAll = () => {
    tracks.desensitized.pause();
    tracks.raw.pause();
    playBtn.textContent = "▶";
  };

  const loadEvent = (eventId, estDurationSec, trigOffsetSec) => {
    pendingSwitchId += 1;
    pauseAll();
    currentEventId = eventId;
    durationSec = estDurationSec || 0;
    triggerOffsetSec = trigOffsetSec || 0;
    currentSec = 0;
    activeMode = "desensitized";
    loadedForEvent = { desensitized: eventId, raw: null };

    tracks.raw.removeAttribute("src");
    tracks.raw.load();
    tracks.desensitized.src = buildUrl(eventId, "desensitized");
    tracks.desensitized.playbackRate = SPEEDS[speedIdx];
    tracks.desensitized.load();

    updateModeButtons("desensitized");
    scrubber.value = "0";
    timeEl.textContent = `00:00 / ${formatClock(durationSec)}`;
    jumpBtn.disabled = triggerOffsetSec <= 0.5;
    jumpBtn.title = triggerOffsetSec > 0.5
      ? `跳过前段预录，直达触发点 (${Math.max(0, triggerOffsetSec - 1.5).toFixed(1)}s)`
      : "触发点位于开头";
  };

  const seekSeconds = (targetSec) => {
    const dur = getEffectiveDuration();
    const clamped = Math.max(0, Math.min(dur > 0 ? dur - 0.05 : targetSec, targetSec));
    currentSec = clamped;
    const tr = getActiveTrack();
    const apply = () => {
      try {
        tr.currentTime = clamped;
      } catch {
        // Ignore out-of-range before metadata
      }
      renderTransport();
    };
    if (tr.readyState >= 1) apply();
    else {
      tr.addEventListener("loadedmetadata", apply, { once: true });
      tr.load();
    }
  };

  const setMode = (nextMode) => {
    const targetMode = nextMode === "raw" ? "raw" : "desensitized";
    if (!currentEventId) return;
    if (targetMode === activeMode) {
      updateModeButtons(targetMode);
      return;
    }

    const switchToken = ++pendingSwitchId;
    const fromTrack = tracks[activeMode];
    const toTrack = tracks[targetMode];
    const wasPlaying = !fromTrack.paused;
    const rate = SPEEDS[speedIdx];

    const performHandoff = () => {
      if (switchToken !== pendingSwitchId) return;
      const liveTime = Number.isFinite(fromTrack.currentTime) ? fromTrack.currentTime : currentSec;
      const dur = toTrack.duration && Number.isFinite(toTrack.duration) ? toTrack.duration : getEffectiveDuration();
      const syncedTime = dur > 0 ? Math.max(0, Math.min(dur - 0.05, liveTime)) : liveTime;
      toTrack.playbackRate = rate;
      try {
        toTrack.currentTime = syncedTime;
      } catch {
        // Best-effort sync
      }
      activeMode = targetMode;
      currentSec = syncedTime;
      if (wasPlaying) {
        const p = toTrack.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
      fromTrack.pause();
      updateModeButtons(targetMode);
      renderTransport();
    };

    if (loadedForEvent[targetMode] === currentEventId && toTrack.readyState >= 2) {
      performHandoff();
      return;
    }

    updateModeButtons(targetMode, targetMode === "raw" ? "正在缓冲本地原件（保持当前进度无缝衔接）..." : "正在切回脱敏副本...");
    loadedForEvent[targetMode] = currentEventId;
    toTrack.src = buildUrl(currentEventId, targetMode);
    toTrack.playbackRate = rate;
    toTrack.addEventListener("canplay", performHandoff, { once: true });
    toTrack.addEventListener(
      "error",
      () => {
        if (switchToken !== pendingSwitchId) return;
        loadedForEvent[targetMode] = null;
        updateModeButtons(activeMode);
        showToast("切换音频轨道失败，请重试", "error");
      },
      { once: true }
    );
    toTrack.load();
  };

  const togglePlay = () => {
    if (!currentEventId) return;
    const tr = getActiveTrack();
    if (tr.paused) {
      const p = tr.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } else {
      tr.pause();
    }
    renderTransport();
  };

  const jumpToTrigger = () => {
    if (!currentEventId) return;
    const target = Math.max(0, triggerOffsetSec - 1.5);
    seekSeconds(target);
    const tr = getActiveTrack();
    if (tr.paused) {
      const p = tr.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  };

  const cycleSpeed = () => {
    speedIdx = (speedIdx + 1) % SPEEDS.length;
    const rate = SPEEDS[speedIdx];
    tracks.desensitized.playbackRate = rate;
    tracks.raw.playbackRate = rate;
    speedBtn.textContent = `${rate.toFixed(1)}x`;
  };

  ["desensitized", "raw"].forEach((modeKey) => {
    const tr = tracks[modeKey];
    tr.addEventListener("timeupdate", () => {
      if (modeKey === activeMode) renderTransport();
    });
    tr.addEventListener("loadedmetadata", () => {
      if (modeKey === activeMode) renderTransport();
    });
    tr.addEventListener("play", () => {
      if (modeKey === activeMode) playBtn.textContent = "❚❚";
    });
    tr.addEventListener("pause", () => {
      if (modeKey === activeMode) playBtn.textContent = "▶";
    });
    tr.addEventListener("ended", () => {
      if (modeKey === activeMode) playBtn.textContent = "▶";
    });
  });

  playBtn.addEventListener("click", togglePlay);
  jumpBtn.addEventListener("click", jumpToTrigger);
  speedBtn.addEventListener("click", cycleSpeed);
  desensBtn.addEventListener("click", () => setMode("desensitized"));
  rawBtn.addEventListener("click", () => setMode("raw"));

  scrubber.addEventListener("input", () => {
    isScrubbing = true;
    const dur = getEffectiveDuration();
    const ratio = Number(scrubber.value) / 1000;
    const t = ratio * dur;
    timeEl.textContent = `${formatClock(t)} / ${formatClock(dur)}`;
    cfg.setRatio(ratio);
    const wf = cfg.getWf();
    if (wf) drawWaveform(cfg.canvasId, wf, ratio);
  });
  scrubber.addEventListener("change", () => {
    isScrubbing = false;
    const dur = getEffectiveDuration();
    seekSeconds((Number(scrubber.value) / 1000) * dur);
  });

  canvas.addEventListener("click", (e) => {
    const wf = cfg.getWf();
    if (!wf) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0.002, Math.min(0.998, (e.clientX - rect.left) / rect.width));
    seekSeconds(ratio * getEffectiveDuration());
  });

  return {
    loadEvent,
    setMode,
    toggleMode: () => setMode(activeMode === "raw" ? "desensitized" : "raw"),
    togglePlay,
    jumpToTrigger,
    pause: pauseAll,
    getMode: () => activeMode,
  };
}

const VIEW_META = {
  overview: {
    eyebrow: "ACOUSTIC FORENSIC ARCHIVE",
    title: "声学存证总览",
    subtitle: "清晰掌握夜间扰民规律、加密存证完整性与外部互证进展",
  },
  evidence: {
    eyebrow: "LOSSLESS EVIDENCE VAULT",
    title: "声学证据库",
    subtitle: "双频带示波波形、点击定位试听与不可变存证核验",
  },
  corroboration: {
    eyebrow: "CORROBORATION LEDGER",
    title: "外部互证台账",
    subtitle: "物业劝阻、社区调解、110 出警回执与邻居证言时间轴",
  },
  export: {
    eyebrow: "PRIVACY-SAFE EXPORT & CORRELATION",
    title: "脱敏导出与双节点",
    subtitle: "隐私安全 ZIP 打包、OpenTimestamps 摘要与双节点方位对比",
  },
};

const BAND_LABELS = {
  low_impact_20_180hz: { text: "低频撞击 (20–180Hz)", short: "低频撞击", cls: "pill-low", color: "#1d4e6b" },
  high_vocal_300_4000hz: { text: "中高频人声 (300–4kHz)", short: "中高频人声", cls: "pill-high", color: "#a34f39" },
  dual_band_impact_and_vocal: { text: "双频混合 (撞击+人声)", short: "双频混合", cls: "pill-amber", color: "#183b32" },
};

const COR_LABELS = {
  property_notice: { text: "物业劝阻", cls: "pill-low" },
  community_mediation: { text: "社区调解", cls: "pill-low" },
  police_call: { text: "110 出警", cls: "pill-danger" },
  neighbor_witness: { text: "邻居互证", cls: "pill-ok" },
  landlord_notice: { text: "房东告知", cls: "pill-amber" },
  cma_test: { text: "CMA 检测", cls: "pill-ok" },
  other: { text: "其他记录", cls: "" },
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showToast(message, type = "info") {
  const bar = $("toast-island");
  const dot = $("toast-dot");
  $("toast-text").textContent = message;
  dot.className = "toast-dot" + (type === "success" ? " success" : type === "error" ? " error" : "");
  bar.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => bar.classList.remove("show"), 3200);
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.json();
}

function formatShortTime(isoStr) {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}:${ss}`;
}

/* Theme Handling */
function initTheme() {
  const saved = localStorage.getItem("ham_theme") || "light";
  applyTheme(saved);
  $("btn-theme-toggle").addEventListener("click", toggleTheme);
}

function toggleTheme() {
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  localStorage.setItem("ham_theme", next);
  applyTheme(next);
  if (state.waveformData) drawWaveform("waveform-canvas", state.waveformData, state.playheadRatio);
  if (state.drawerWaveformData) drawWaveform("drawer-waveform-canvas", state.drawerWaveformData, state.drawerPlayheadRatio);
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  $("icon-moon").classList.toggle("hidden", theme === "dark");
  $("icon-sun").classList.toggle("hidden", theme !== "dark");
}

/* Tab Navigation */
function switchTab(tabName) {
  if (!VIEW_META[tabName]) return;
  state.activeTab = tabName;
  $("page-eyebrow").textContent = VIEW_META[tabName].eyebrow;
  $("view-title").textContent = VIEW_META[tabName].title;
  $("view-subtitle").textContent = VIEW_META[tabName].subtitle;

  document.querySelectorAll(".rail-item").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "evidence" && state.selectedEventId) {
    loadVaultWaveform(state.selectedEventId);
  }
}

/* Command Palette */
const COMMANDS = [
  { label: "前往：声学存证总览", hint: "视图", run: () => switchTab("overview") },
  { label: "前往：声学证据库", hint: "视图", run: () => switchTab("evidence") },
  { label: "前往：外部互证台账", hint: "视图", run: () => switchTab("corroboration") },
  { label: "前往：脱敏导出与双节点", hint: "视图", run: () => switchTab("export") },
  { label: "执行全库哈希链与 FLAC 完整性审计", hint: "审计", run: () => handleVerifyChain() },
  { label: "一键导出隐私脱敏 ZIP 分享包", hint: "脱敏", run: () => { switchTab("export"); triggerShareExport(); } },
  { label: "切换日间卷宗纸 / 深夜森林暗色模式", hint: "主题", run: () => toggleTheme() },
];

function openCommandPalette() {
  $("cmd-backdrop").classList.remove("hidden");
  $("cmd-input").value = "";
  renderCommandList("");
  $("cmd-input").focus();
}

function closeCommandPalette() {
  $("cmd-backdrop").classList.add("hidden");
}

function renderCommandList(query) {
  const q = query.trim().toLowerCase();
  const matched = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
  const list = $("cmd-list");
  if (!matched.length) {
    list.innerHTML = `<div class="empty-state" style="min-height:80px"><p>未匹配到快捷命令</p></div>`;
    return;
  }
  list.innerHTML = matched
    .map((c, idx) => `<button type="button" class="cmd-item" data-idx="${idx}"><span>${escapeHtml(c.label)}</span><span>${escapeHtml(c.hint)}</span></button>`)
    .join("");
  list.querySelectorAll(".cmd-item").forEach((btn, idx) => {
    btn.addEventListener("click", () => {
      closeCommandPalette();
      matched[idx].run();
    });
  });
}

/* SVG Donut Chart (Willowsum Style) */
function renderBandDonut(bandCounts, total) {
  const wrap = $("band-donut-wrap");
  const legend = $("band-legend");
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const entries = [
    { key: "dual_band_impact_and_vocal", label: "双频混合", color: isDark ? "#6ec49e" : "#183b32" },
    { key: "low_impact_20_180hz", label: "低频撞击", color: isDark ? "#6cb4e4" : "#1d4e6b" },
    { key: "high_vocal_300_4000hz", label: "中高频人声", color: isDark ? "#e58d6f" : "#a34f39" },
  ];

  const r = 58;
  const c = 2 * Math.PI * r;
  const denom = Math.max(1, total);
  let offset = 0;

  const segments = entries
    .map((e) => {
      const val = bandCounts[e.key] || 0;
      const frac = total > 0 ? val / denom : 0;
      const len = frac * c;
      const seg = `<circle cx="80" cy="80" r="${r}" fill="none" stroke="${e.color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${(c - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 80 80)" />`;
      offset += len;
      return seg;
    })
    .join("");

  wrap.innerHTML = `
    <svg width="160" height="160" viewBox="0 0 160 160" aria-label="频段分布环图">
      <circle cx="80" cy="80" r="${r}" fill="none" stroke="var(--border-rule)" stroke-width="18" opacity="0.45" />
      ${segments}
      <text x="80" y="77" text-anchor="middle" font-size="24" font-weight="600" fill="var(--ink-primary)" class="serif tabular">${total}</text>
      <text x="80" y="96" text-anchor="middle" font-size="11" fill="var(--ink-muted)">总存证次数</text>
    </svg>
  `;

  legend.innerHTML = entries
    .map((e) => {
      const val = bandCounts[e.key] || 0;
      const pct = total > 0 ? Math.round((val / denom) * 100) : 0;
      return `
        <div class="donut-legend-row">
          <span class="legend-dot" style="background:${e.color}"></span>
          <span>${e.label}</span>
          <strong class="mono">${val} 次</strong>
          <span class="mono" style="color:var(--ink-muted)">${pct}%</span>
        </div>
      `;
    })
    .join("");
}

/* Nocturnal Bar Chart with Dashed Average Guide */
function renderHourlyChart(buckets) {
  const wrap = $("hourly-chart-wrap");
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));
  const width = 680;
  const height = 210;
  const padL = 28;
  const padR = 12;
  const padT = 20;
  const padB = 30;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const step = chartW / buckets.length;
  const barW = Math.max(9, step - 9);

  const nightStart = padL + 2 * step;
  const nightW = 9 * step;

  let grid = "";
  [0.33, 0.66, 1.0].forEach((r) => {
    const y = (padT + chartH * (1 - r)).toFixed(1);
    grid += `<line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="var(--border-rule)" stroke-width="1" />`;
  });

  let bars = "";
  buckets.forEach((b, idx) => {
    const x = padL + idx * step + (step - barW) / 2;
    const h = b.count > 0 ? Math.max(8, (b.count / maxCount) * chartH) : 2;
    const y = padT + chartH - h;
    const isNight = b.hour >= 22 || b.hour < 7;
    const fill = b.count === 0 ? "var(--border-rule)" : isNight ? "var(--accent)" : "var(--ink-muted)";
    bars += `
      <g>
        <title>${b.label} | ${b.count} 次 | 累计 ${b.total_duration_sec}s | 最大 +${b.max_delta_db} dB</title>
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}" opacity="${b.count === 0 ? 0.5 : 0.9}" />
        ${b.count > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--ink-primary)" class="mono">${b.count}</text>` : ""}
        <text x="${(x + barW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="10.5" fill="var(--ink-muted)" class="mono">${idx % 2 === 0 ? String(b.hour).padStart(2, "0") : ""}</text>
      </g>
    `;
  });

  wrap.innerHTML = `
    <svg class="hourly-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">
      <rect x="${nightStart.toFixed(1)}" y="${padT}" width="${nightW.toFixed(1)}" height="${chartH}" rx="4" fill="var(--accent-soft)" opacity="0.55" />
      ${grid}
      <line x1="${padL}" y1="${padT + chartH}" x2="${width - padR}" y2="${padT + chartH}" stroke="var(--border-strong)" stroke-width="1" />
      ${bars}
    </svg>
  `;
}

/* Taxonomy Loading & Select Population */
async function loadTaxonomy() {
  const tax = await apiFetch("/api/taxonomy");
  state.taxonomy = tax;
  state.categoryLookup = {};
  state.directionLookup = {};

  tax.category_groups.forEach((g) => {
    g.items.forEach((item) => {
      state.categoryLookup[item.code] = { ...item, group: g.group, group_label: g.group_label };
    });
  });
  tax.directions.forEach((d) => {
    state.directionLookup[d.code] = d;
  });

  const buildCategoryOptions = (placeholder, includeUnclassified = false) => {
    let html = `<option value="">${placeholder}</option>`;
    if (includeUnclassified) {
      html += `<option value="unclassified">未分类（待打标）</option>`;
    }
    tax.category_groups.forEach((g) => {
      html += `<optgroup label="${escapeHtml(g.group_label)}">`;
      g.items.forEach((item) => {
        html += `<option value="${escapeHtml(item.code)}">${escapeHtml(item.label)}</option>`;
      });
      html += `</optgroup>`;
    });
    return html;
  };

  const buildDirectionOptions = (placeholder) => {
    let html = `<option value="">${placeholder}</option>`;
    tax.directions.forEach((d) => {
      html += `<option value="${escapeHtml(d.code)}">${escapeHtml(d.label)}</option>`;
    });
    return html;
  };

  $("rev-label").innerHTML = buildCategoryOptions("-- 选择细化噪声类型 --");
  $("drw-rev-label").innerHTML = buildCategoryOptions("-- 选择细化噪声类型 --");
  $("filter-label").innerHTML = buildCategoryOptions("全部噪声类型", true);

  $("rev-direction").innerHTML = buildDirectionOptions("-- 选择声源方位 --");
  $("drw-rev-direction").innerHTML = buildDirectionOptions("-- 声源方位归属 --");
  $("filter-direction").innerHTML = buildDirectionOptions("全部方位归属");
}

function getCategoryDisplay(code) {
  if (!code) return "未分类";
  return state.categoryLookup[code]?.label || code;
}

function getDirectionDisplay(code, short = true) {
  if (!code) return "方位待定";
  const d = state.directionLookup[code];
  return d ? (short ? d.short : d.label) : code;
}

function renderTaxonomyCharts(categoryCounts, directionCounts, total) {
  const denom = Math.max(1, total);
  const groupFill = {
    impact: "fill-low",
    vocal: "fill-high",
    media: "fill-amber",
    domestic: "",
    ambient: "fill-muted",
    unclassified: "fill-muted",
  };

  const catWrap = $("category-rank-list");
  if (!categoryCounts || !categoryCounts.length) {
    catWrap.innerHTML = `<div class="empty-state" style="min-height:110px"><p>暂无分类统计数据</p></div>`;
  } else {
    catWrap.innerHTML = categoryCounts
      .slice(0, 6)
      .map((item) => {
        const pct = Math.round((item.count / denom) * 100);
        const fillCls = groupFill[item.group] || "";
        return `
          <button type="button" class="rank-item" data-filter-cat="${escapeHtml(item.code)}">
            <div class="rank-top">
              <span class="rank-name">
                <span>${escapeHtml(item.label)}</span>
                <span class="pill-tag" style="font-size:11px; padding:1px 7px">${escapeHtml(item.group_label)}</span>
              </span>
              <span class="rank-nums mono">${item.count} 次 · ${item.total_duration_sec.toFixed(1)}s (${pct}%)</span>
            </div>
            <div class="rank-track"><div class="rank-fill ${fillCls}" style="width:${pct}%"></div></div>
          </button>
        `;
      })
      .join("");
    catWrap.querySelectorAll("button[data-filter-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("filter-label").value = btn.dataset.filterCat;
        $("filter-direction").value = "";
        switchTab("evidence");
        loadEvents();
      });
    });
  }

  const dirFill = {
    upstairs: "",
    diagonal_upstairs: "fill-low",
    downstairs: "fill-amber",
    adjacent: "fill-high",
    uncertain: "fill-muted",
  };

  const dirWrap = $("direction-rank-list");
  if (!directionCounts || !directionCounts.length) {
    dirWrap.innerHTML = `<div class="empty-state" style="min-height:110px"><p>暂无方位归属统计</p></div>`;
  } else {
    dirWrap.innerHTML = directionCounts
      .slice(0, 6)
      .map((item) => {
        const pct = Math.round((item.count / denom) * 100);
        const fillCls = dirFill[item.code] ?? "fill-muted";
        return `
          <button type="button" class="rank-item" data-filter-dir="${escapeHtml(item.code)}">
            <div class="rank-top">
              <span class="rank-name">${escapeHtml(item.label)}</span>
              <span class="rank-nums mono">${item.count} 次 (${pct}%)</span>
            </div>
            <div class="rank-track"><div class="rank-fill ${fillCls}" style="width:${pct}%"></div></div>
          </button>
        `;
      })
      .join("");
    dirWrap.querySelectorAll("button[data-filter-dir]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("filter-direction").value = btn.dataset.filterDir;
        $("filter-label").value = "";
        switchTab("evidence");
        loadEvents();
      });
    });
  }
}

/* Load Overview */
async function loadOverview() {
  const q = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : "";
  const ov = await apiFetch(`/api/overview${q}`);
  state.overview = ov;

  $("demo-badge").classList.toggle("hidden", !ov.demo_mode);
  $("rail-node-id").textContent = ov.node_id;
  $("rail-avatar").textContent = ov.node_id.slice(0, 2).toUpperCase();
  $("rail-cal-schedule").textContent = `${ov.device_calibrated ? "已校准 SPL" : "未校准 dBFS"} · ${ov.schedule_start}–${ov.schedule_end}`;

  const unverified = Math.max(0, ov.total_events - ov.verified_events);
  const navCount = $("nav-unverified-count");
  navCount.textContent = String(unverified);
  navCount.classList.toggle("hidden", unverified === 0);

  const dateSelect = $("global-date-select");
  const prevVal = state.selectedDate;
  dateSelect.innerHTML = `<option value="">全部监测日期 (${ov.available_dates.length}天)</option>` +
    ov.available_dates.map((d) => `<option value="${d}">${d}</option>`).join("");
  dateSelect.value = prevVal;

  $("kpi-total-events").textContent = String(ov.total_events);
  $("kpi-verified-ratio").textContent = `${ov.verified_events} / ${ov.total_events} 已人工复核`;
  $("kpi-total-duration").textContent = `${ov.total_duration_sec.toFixed(1)} s`;
  $("kpi-schedule-window").textContent = `监测窗 ${ov.schedule_start}–${ov.schedule_end}`;
  $("kpi-max-delta").textContent = `+${ov.max_delta_db.toFixed(1)} dB`;
  $("kpi-cal-status").textContent = ov.device_calibrated ? "已校准声压级 dB SPL" : "相对静音基线（未校准 dBFS）";
  $("kpi-corroboration-count").textContent = `${ov.corroboration_count} 条`;

  const dot = $("topbar-chain-dot");
  dot.className = "live-dot" + (ov.chain_valid ? "" : " danger");
  $("summary-pill-text").textContent = ov.chain_valid
    ? (unverified > 0 ? `哈希链完整 · ${unverified} 条待复核` : "全部证据已复核且哈希链完整")
    : `哈希链异常 (${ov.chain_errors.length})`;

  renderBandDonut(ov.band_counts, ov.total_events);
  renderHourlyChart(ov.hourly_histogram);
  renderTaxonomyCharts(ov.category_counts, ov.direction_counts, ov.total_events);
}

/* Load Events (Overview Table + Evidence Vault List) */
async function loadEvents() {
  const params = new URLSearchParams();
  if (state.selectedDate) params.set("date", state.selectedDate);
  const band = $("filter-band").value;
  const verified = $("filter-verified").value;
  const label = $("filter-label").value;
  const direction = $("filter-direction").value;
  if (band) params.set("band", band);
  if (verified) params.set("verified", verified);
  if (label) params.set("label", label);
  if (direction) params.set("direction", direction);

  const events = await apiFetch(`/api/events?${params.toString()}`);
  state.events = events;
  $("vault-count-pill").textContent = `${events.length} 条`;

  // Overview Table
  const tbody = $("overview-events-tbody");
  if (!events.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--ink-muted); padding:28px">暂无声学存证记录</td></tr>`;
  } else {
    tbody.innerHTML = events
      .slice(0, 8)
      .map((ev) => {
        const r = ev.raw_evidence;
        const m = ev.algo_metrics;
        const h = ev.human_review;
        const bMeta = BAND_LABELS[m.trigger_band] || { short: m.trigger_band, cls: "" };
        const catText = h.label ? getCategoryDisplay(h.label) : bMeta.short;
        const dirText = getDirectionDisplay(h.direction, true);
        const dirCls = h.direction === "upstairs" ? "pill-low" : h.direction === "uncertain" || !h.direction ? "" : "pill-amber";
        const revPill = h.verified
          ? `<span class="pill-tag pill-ok">已复核</span>`
          : `<span class="pill-tag pill-amber">待复核</span>`;
        return `
          <tr data-drawer-id="${ev.event_id}">
            <td class="mono" style="font-weight:600">${formatShortTime(r.trigger_time)}</td>
            <td><span class="pill-tag ${bMeta.cls}">${escapeHtml(catText)}</span></td>
            <td><span class="pill-tag ${dirCls}">${escapeHtml(dirText)}</span></td>
            <td>${revPill}</td>
            <td class="mono num-col">${m.duration_sec.toFixed(1)} s</td>
            <td class="mono num-col" style="font-weight:600">+${m.delta_db.toFixed(1)} dB</td>
          </tr>
        `;
      })
      .join("");
    tbody.querySelectorAll("tr[data-drawer-id]").forEach((tr) => {
      tr.addEventListener("click", () => openEvidenceDrawer(tr.dataset.drawerId));
    });
  }

  // Corroboration event select
  const corSel = $("cor-event-id");
  const curCorVal = corSel.value;
  corSel.innerHTML = `<option value="">-- 不关联特定音频 --</option>` +
    events.map((e) => `<option value="${e.event_id}">${formatShortTime(e.raw_evidence.trigger_time)} · ${e.event_id}</option>`).join("");
  corSel.value = curCorVal;

  // Prune selections no longer in filtered list
  const visibleSet = new Set(events.map((e) => e.event_id));
  for (const id of [...state.selectedIds]) {
    if (!visibleSet.has(id)) state.selectedIds.delete(id);
  }
  syncBatchBar();

  // Vault List
  const listEl = $("event-list");
  if (!events.length) {
    listEl.innerHTML = `<div class="empty-state"><p>当前筛选条件下暂无记录。</p></div>`;
    $("inspector-empty").classList.remove("hidden");
    $("inspector-content").classList.add("hidden");
    state.selectedEventId = null;
    if (vaultABPlayer) vaultABPlayer.pause();
    return;
  }

  listEl.innerHTML = events
    .map((ev) => {
      const m = ev.algo_metrics;
      const h = ev.human_review;
      const bMeta = BAND_LABELS[m.trigger_band] || { short: m.trigger_band, cls: "" };
      const selected = ev.event_id === state.selectedEventId ? "selected" : "";
      const checked = state.selectedIds.has(ev.event_id) ? "checked" : "";
      const catText = h.label ? getCategoryDisplay(h.label) : bMeta.short;
      const dirText = h.direction ? ` · ${getDirectionDisplay(h.direction, true)}` : "";
      const revPill = h.verified
        ? `<span class="pill-tag pill-ok">已复核</span>`
        : `<span class="pill-tag pill-amber">待复核</span>`;
      return `
        <div class="vault-row">
          <input type="checkbox" class="vault-check" data-check-id="${ev.event_id}" aria-label="勾选 ${ev.event_id}" ${checked} />
          <button type="button" class="vault-item ${selected}" data-id="${ev.event_id}">
            <div class="vault-item-top">
              <span class="mono">${formatShortTime(ev.raw_evidence.trigger_time)}</span>
              ${revPill}
            </div>
            <div class="vault-item-bottom">
              <span>${escapeHtml(catText)}${escapeHtml(dirText)}</span>
              <strong class="mono">+${m.delta_db.toFixed(1)} dB · ${m.duration_sec.toFixed(1)}s</strong>
            </div>
          </button>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll(".vault-check").forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = cb.dataset.checkId;
      if (cb.checked) state.selectedIds.add(id);
      else state.selectedIds.delete(id);
      syncBatchBar();
    });
  });

  listEl.querySelectorAll(".vault-item").forEach((btn) => {
    btn.addEventListener("click", () => selectVaultEvent(btn.dataset.id));
  });

  if (!state.selectedEventId || !events.some((e) => e.event_id === state.selectedEventId)) {
    selectVaultEvent(events[0].event_id);
  } else {
    renderVaultInspector(events.find((e) => e.event_id === state.selectedEventId), false);
  }
}

function syncBatchBar() {
  const count = state.selectedIds.size;
  const countEl = $("batch-selected-count");
  const actionsEl = $("batch-actions-row");
  if (countEl) countEl.textContent = `已选 ${count} 条`;
  if (actionsEl) actionsEl.classList.toggle("hidden", count === 0);
}

async function runBatchReview(label, direction, notes) {
  const ids = [...state.selectedIds];
  if (!ids.length) {
    showToast("请先勾选需要批量复核的记录", "error");
    return;
  }
  const btns = ["btn-batch-self", "btn-batch-street", "btn-batch-upstairs"].map((id) => $(id));
  btns.forEach((b) => { if (b) b.disabled = true; });
  try {
    const res = await apiFetch("/api/events/batch-review", {
      method: "POST",
      body: JSON.stringify({
        event_ids: ids,
        verified: true,
        label,
        direction,
        notes,
      }),
    });
    state.selectedIds.clear();
    syncBatchBar();
    showToast(`已批量复核 ${res.updated_count} 条记录（原始哈希不变）`, "success");
    await Promise.all([loadOverview(), loadEvents()]);
  } catch (err) {
    showToast(`批量复核失败: ${err.message}`, "error");
  } finally {
    btns.forEach((b) => { if (b) b.disabled = false; });
  }
}

/* Vault Inspector */
function selectVaultEvent(eventId) {
  state.selectedEventId = eventId;
  state.playheadRatio = 0;
  document.querySelectorAll(".vault-item").forEach((el) => {
    el.classList.toggle("selected", el.dataset.id === eventId);
  });
  const ev = state.events.find((e) => e.event_id === eventId);
  if (ev) {
    renderVaultInspector(ev, true);
    loadVaultWaveform(eventId);
  }
}

function renderVaultInspector(ev, reloadAudio = true) {
  $("inspector-empty").classList.add("hidden");
  $("inspector-content").classList.remove("hidden");

  const r = ev.raw_evidence;
  const m = ev.algo_metrics;
  const h = ev.human_review;
  const bMeta = BAND_LABELS[m.trigger_band] || { text: m.trigger_band, cls: "" };

  $("ins-event-id").textContent = ev.event_id;
  const pill = $("ins-band-pill");
  pill.textContent = bMeta.text;
  pill.className = `pill-tag ${bMeta.cls}`;

  $("ins-time-range").textContent = `${formatShortTime(r.start_time)} → ${formatShortTime(r.end_time)}（触发: ${formatShortTime(r.trigger_time)}）`;
  $("ins-peak").textContent = `${m.peak_dbfs.toFixed(1)} dBFS`;
  $("ins-delta").textContent = `+${m.delta_db.toFixed(1)} dB`;
  $("ins-duration").textContent = `${m.duration_sec.toFixed(1)} s`;

  $("ins-node").textContent = `${r.node_id} (${r.location_tag})`;
  $("ins-sr-cal").textContent = `${r.sample_rate} Hz · ${r.device_calibrated ? "已校准" : "未校准 (dBFS)"}`;
  $("ins-sha256").textContent = r.sha256;
  $("ins-chain-hash").textContent = r.chain_hash || "-";

  $("rev-label").value = h.label || "";
  $("rev-direction").value = h.direction || "";
  $("rev-verified").checked = Boolean(h.verified);
  $("rev-notes").value = h.notes || "";

  if (reloadAudio && vaultABPlayer) {
    vaultABPlayer.loadEvent(ev.event_id, m.duration_sec, calcTriggerOffsetSec(ev));
  }
}

/* Slide-Over Evidence Drawer */
async function openEvidenceDrawer(eventId) {
  const ev = state.events.find((e) => e.event_id === eventId);
  if (!ev) return;
  state.drawerEventId = eventId;
  state.drawerPlayheadRatio = 0;

  const r = ev.raw_evidence;
  const m = ev.algo_metrics;
  const h = ev.human_review;
  const bMeta = BAND_LABELS[m.trigger_band] || { short: m.trigger_band, cls: "" };

  $("drw-node-meta").textContent = `${r.node_id} · ${r.location_tag} · ${r.sample_rate} Hz`;
  $("drw-event-id").textContent = ev.event_id;
  $("drw-time").textContent = formatShortTime(r.trigger_time);
  $("drw-peak").textContent = `${m.peak_dbfs.toFixed(1)} dBFS`;
  $("drw-delta").textContent = `+${m.delta_db.toFixed(1)} dB`;
  $("drw-dur").textContent = `${m.duration_sec.toFixed(1)} s`;

  const tag = $("drw-band-tag");
  tag.textContent = bMeta.short;
  tag.className = `pill-tag ${bMeta.cls}`;

  $("drw-sha256").textContent = r.sha256;
  $("drw-rev-label").value = h.label || "";
  $("drw-rev-direction").value = h.direction || "";
  $("drw-rev-verified").checked = Boolean(h.verified);
  $("drw-rev-notes").value = h.notes || "";

  if (drawerABPlayer) {
    drawerABPlayer.loadEvent(ev.event_id, m.duration_sec, calcTriggerOffsetSec(ev));
  }
  $("drawer-scrim").classList.remove("hidden");
  $("evidence-drawer").classList.add("open");

  try {
    state.drawerWaveformData = await apiFetch(`/api/events/${encodeURIComponent(eventId)}/waveform?buckets=120`);
    drawWaveform("drawer-waveform-canvas", state.drawerWaveformData, state.drawerPlayheadRatio);
  } catch {
    state.drawerWaveformData = null;
  }
}

function closeEvidenceDrawer() {
  $("evidence-drawer").classList.remove("open");
  $("drawer-scrim").classList.add("hidden");
  if (drawerABPlayer) drawerABPlayer.pause();
}

/* Shared Oscilloscope Waveform Renderer */
async function loadVaultWaveform(eventId) {
  try {
    state.waveformData = await apiFetch(`/api/events/${encodeURIComponent(eventId)}/waveform?buckets=160`);
    drawWaveform("waveform-canvas", state.waveformData, state.playheadRatio);
  } catch {
    state.waveformData = null;
  }
}

function drawWaveform(canvasId, wf, playheadRatio) {
  if (!wf) return;
  const canvas = $(canvasId);
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 420;
  const cssH = canvasId === "drawer-waveform-canvas" ? 128 : 148;
  canvas.width = Math.floor(cssW * dpr);
  canvas.height = Math.floor(cssH * dpr);
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const styles = getComputedStyle(document.documentElement);
  const lowColor = styles.getPropertyValue("--signal-low").trim();
  const highColor = styles.getPropertyValue("--signal-high").trim();
  const ruleColor = styles.getPropertyValue("--border-rule").trim();
  const accentColor = styles.getPropertyValue("--accent").trim();
  const mutedInk = styles.getPropertyValue("--ink-muted").trim();

  const midY = cssH / 2;

  ctx.strokeStyle = ruleColor;
  ctx.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach((r) => {
    const y = Math.round(cssH * r) + 0.5;
    ctx.beginPath();
    ctx.setLineDash(r === 0.5 ? [] : [3, 3]);
    ctx.moveTo(0, y);
    ctx.lineTo(cssW, y);
    ctx.stroke();
  });
  ctx.setLineDash([]);

  ctx.fillStyle = mutedInk;
  ctx.font = "10px monospace";
  [0.25, 0.5, 0.75].forEach((r) => {
    const x = Math.round(cssW * r) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssH);
    ctx.stroke();
    ctx.fillText(`${(wf.duration_sec * r).toFixed(1)}s`, x + 4, 12);
  });

  const n = wf.buckets;
  const step = cssW / Math.max(1, n);
  for (let i = 0; i < n; i++) {
    const x = i * step + 0.8;
    const w = Math.max(1.4, step - 1.4);
    const lowH = wf.low_energy[i] * (midY - 12);
    const highH = wf.high_energy[i] * (midY - 12);

    ctx.fillStyle = lowColor;
    ctx.fillRect(x, midY - lowH, w, Math.max(1, lowH));
    ctx.fillStyle = highColor;
    ctx.fillRect(x, midY + 1, w, Math.max(1, highH));
  }

  // Trigger onset vertical marker (shows where pre-roll ends and noise starts)
  if (wf.trigger_offset_sec > 0.5 && wf.duration_sec > 0) {
    const tx = Math.min(cssW - 2, Math.max(2, (wf.trigger_offset_sec / wf.duration_sec) * cssW));
    ctx.save();
    ctx.strokeStyle = highColor;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(tx, 0);
    ctx.lineTo(tx, cssH);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = highColor;
    ctx.font = "bold 10px monospace";
    const tLabelX = tx > cssW - 44 ? tx - 38 : tx + 4;
    ctx.fillText(`触发 ${wf.trigger_offset_sec.toFixed(0)}s`, tLabelX, 24);
    ctx.restore();
  }

  if (playheadRatio > 0) {
    const px = Math.min(cssW - 1, Math.max(1, playheadRatio * cssW));
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, cssH);
    ctx.stroke();

    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.closePath();
    ctx.fill();

    const secLabel = `${(wf.duration_sec * playheadRatio).toFixed(1)}s`;
    ctx.font = "bold 11px monospace";
    const labelX = px > cssW - 48 ? px - 40 : px + 5;
    ctx.fillText(secLabel, labelX, cssH - 6);
  }
}

/* Corroboration & Dual-Node */
async function loadCorroborations() {
  const q = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : "";
  const logs = await apiFetch(`/api/corroborations${q}`);
  const wrap = $("corroboration-list");

  if (!logs.length) {
    wrap.innerHTML = `<div class="empty-state"><p>暂无外部互证记录。建议在联系物业、社区或报警后及时录入留痕。</p></div>`;
    return;
  }

  wrap.innerHTML = logs
    .map((item) => {
      const meta = COR_LABELS[item.category] || { text: item.category, cls: "" };
      return `
        <div class="timeline-card">
          <div class="section-row-between">
            <span class="pill-tag ${meta.cls}">${meta.text}</span>
            <span class="mono micro-caption">${formatShortTime(item.logged_at)}</span>
          </div>
          <p class="timeline-summary">${escapeHtml(item.summary)}</p>
          <div class="timeline-meta mono">
            <span>编号: ${escapeHtml(item.reference_code || "-")}</span>
            <span>关联事件: ${escapeHtml(item.related_event_id || "未指定")}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

async function loadCorrelateAndConfig() {
  const q = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : "";
  const [pairs, cfg, nodes, storage] = await Promise.all([
    apiFetch(`/api/correlate${q}`),
    apiFetch("/api/config"),
    apiFetch("/api/nodes"),
    apiFetch(`/api/storage${q}`),
  ]);

  const storageGrid = $("storage-grid");
  if (storageGrid) {
    const pctTotal = Math.min(100, Math.round((storage.evidence_mb / Math.max(1, storage.max_evidence_mb)) * 100));
    storageGrid.innerHTML = `
      <div><span class="meta-label">证据库已用 / 上限</span><strong>${storage.evidence_mb} MB / ${storage.max_evidence_mb} MB (${pctTotal}%)</strong></div>
      <div><span class="meta-label">今日录证 / 日熔断线</span><strong>${storage.daily_evidence_mb} MB / ${storage.max_daily_evidence_mb} MB</strong></div>
      <div><span class="meta-label">衍生分享包 / 探针缓存</span><strong>${storage.exports_mb} MB / ${storage.raw_mb} MB</strong></div>
      <div><span class="meta-label">磁盘剩余 / 保护底线</span><strong>${(storage.free_disk_mb / 1024).toFixed(2)} GB / ${(storage.min_free_disk_mb / 1024).toFixed(2)} GB</strong></div>
    `;
  }

  const authBadge = $("ingest-auth-badge");
  if (authBadge) {
    authBadge.textContent = cfg.ingest_token_required ? "局域网令牌保护" : "本机直连";
    authBadge.className = "pill-tag " + (cfg.ingest_token_required ? "pill-amber" : "pill-ok");
  }

  const nodesStrip = $("nodes-strip");
  if (nodesStrip) {
    nodesStrip.innerHTML = nodes.length
      ? nodes
          .map(
            (n) => `
            <span class="node-chip mono">
              <span class="live-dot"></span>
              <strong>${escapeHtml(n.node_id)}</strong>
              <span style="color:var(--ink-muted)">${escapeHtml(n.location_tag)} · ${n.event_count} 条</span>
            </span>`
          )
          .join("")
      : `<span class="micro-caption">尚无采集节点入库记录</span>`;
  }

  const tableWrap = $("correlate-table-wrap");
  if (!pairs.length) {
    tableWrap.innerHTML = `<div class="empty-state"><p>当前未检测到可匹配的 ceiling 与 room_center 双节点事件。</p></div>`;
  } else {
    const assessLabel = {
      likely_ceiling_source: `<span class="pill-tag pill-low">指向正上方/天花板</span>`,
      likely_room_or_floor_source: `<span class="pill-tag pill-amber">偏向室内/本户源</span>`,
      ambiguous_diffuse: `<span class="pill-tag">漫反射/环境声</span>`,
    };
    tableWrap.innerHTML = `
      <table class="archival-table">
        <thead>
          <tr>
            <th>顶部节点</th>
            <th>中部节点</th>
            <th>时差</th>
            <th>Δ低频</th>
            <th>Δ高频</th>
            <th>方位推断</th>
          </tr>
        </thead>
        <tbody class="mono">
          ${pairs
            .map(
              (p) => `
            <tr>
              <td><span class="cell-truncate" title="${escapeHtml(p.ceiling_event_id)}">${escapeHtml(p.ceiling_event_id)}</span></td>
              <td><span class="cell-truncate" title="${escapeHtml(p.center_event_id)}">${escapeHtml(p.center_event_id)}</span></td>
              <td>${p.time_diff_sec.toFixed(2)}s</td>
              <td>${p.low_band_diff_db >= 0 ? "+" : ""}${p.low_band_diff_db.toFixed(1)} dB</td>
              <td>${p.high_band_diff_db >= 0 ? "+" : ""}${p.high_band_diff_db.toFixed(1)} dB</td>
              <td>${assessLabel[p.assessment] || p.assessment}</td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    `;
  }

  $("config-grid").innerHTML = `
    <div><span class="meta-label">节点 ID / 位置</span><strong>${escapeHtml(cfg.node_id)} (${escapeHtml(cfg.location_tag)})</strong></div>
    <div><span class="meta-label">采样率 / 计量状态</span><strong>${cfg.sample_rate} Hz · ${cfg.calibrated ? "已校准" : "未校准 dBFS"}</strong></div>
    <div><span class="meta-label">低频撞击带</span><strong>${cfg.low_band_hz[0]}–${cfg.low_band_hz[1]} Hz (Δ≥${cfg.low_delta_db} dB)</strong></div>
    <div><span class="meta-label">中高频人声带</span><strong>${cfg.high_band_hz[0]}–${cfg.high_band_hz[1]} Hz (Δ≥${cfg.high_delta_db} dB)</strong></div>
    <div><span class="meta-label">夜间自动窗口</span><strong>${cfg.schedule_enabled ? `${cfg.schedule_start} – ${cfg.schedule_end}` : "未启用"}</strong></div>
    <div><span class="meta-label">预录 / 尾录 / 清理</span><strong>${cfg.pre_roll_sec}s / ${cfg.post_roll_sec}s / raw ${cfg.raw_retention_days} 天</strong></div>
  `;
}

/* Actions */
async function handleVerifyChain() {
  const btn = $("btn-verify-chain-top");
  btn.disabled = true;
  $("chain-badge-text").textContent = "校验中...";
  try {
    const res = await apiFetch("/api/chain/verify", { method: "POST" });
    if (res.valid) {
      $("chain-badge-text").textContent = `哈希链完整 (${res.checked_events})`;
      showToast(`全库 ${res.checked_events} 条记录与 FLAC SHA-256 校验通过`, "success");
    } else {
      $("chain-badge-text").textContent = `异常 (${res.errors.length})`;
      showToast(`检测到 ${res.errors.length} 处完整性异常，请核查`, "error");
    }
    await loadOverview();
  } catch (err) {
    showToast(`校验失败: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

async function saveReviewFor(eventId, verified, label, direction, notes, btnId) {
  if (!eventId) return;
  const btn = $(btnId);
  btn.disabled = true;
  try {
    await apiFetch(`/api/events/${encodeURIComponent(eventId)}/review`, {
      method: "PATCH",
      body: JSON.stringify({ verified, label: label || null, direction: direction || "", notes }),
    });
    showToast("人工复核记录已保存（原始文件与哈希不变）", "success");
    await Promise.all([loadOverview(), loadEvents()]);
  } catch (err) {
    showToast(`保存失败: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

async function handleAddCorroboration(e) {
  e.preventDefault();
  const btn = $("btn-add-corroboration");
  btn.disabled = true;
  try {
    await apiFetch("/api/corroborations", {
      method: "POST",
      body: JSON.stringify({
        category: $("cor-category").value,
        reference_code: $("cor-ref").value.trim(),
        related_event_id: $("cor-event-id").value,
        summary: $("cor-summary").value.trim(),
      }),
    });
    $("cor-ref").value = "";
    $("cor-summary").value = "";
    showToast("外部互证记录已写入台账", "success");
    await Promise.all([loadOverview(), loadCorroborations()]);
  } catch (err) {
    showToast(`写入失败: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

async function triggerShareExport() {
  const payload = {
    date: state.selectedDate || null,
    include_lowpass_audio: $("exp-include-audio").checked,
    cutoff_hz: Number($("exp-cutoff").value),
    include_notes: $("exp-include-notes").checked,
  };
  const btn = $("btn-run-export");
  btn.disabled = true;
  try {
    const res = await apiFetch("/api/export/share", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const kb = (res.size_bytes / 1024).toFixed(1);
    const box = $("export-result");
    box.classList.remove("hidden");
    box.innerHTML = `
      <div>
        <div class="section-label mono">${escapeHtml(res.filename)}</div>
        <div class="micro-caption">大小 ${kb} KB · 范围 ${escapeHtml(res.scope)} · ${res.include_lowpass_audio ? "含低通脱敏音频" : "纯指标与哈希清单"}</div>
      </div>
      <a class="btn btn-forest" href="${res.download_url}" download>下载 ZIP</a>
    `;
    showToast(`脱敏包 ${res.filename} 已生成 (${kb} KB)`, "success");
  } catch (err) {
    showToast(`导出失败: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

async function handleAudioUpload(e) {
  e.preventDefault();
  const fileInput = $("upl-file");
  const file = fileInput.files && fileInput.files[0];
  if (!file) {
    showToast("请先选择要导入的音频文件", "error");
    return;
  }
  const startVal = $("upl-start-time").value;
  if (!startVal) {
    showToast("请填写录音开始时间", "error");
    return;
  }

  const btn = $("btn-run-upload");
  btn.disabled = true;
  $("upl-status-text").textContent = "正在解码分析并写入哈希链，请稍候...";

  try {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("start_time", startVal.length === 16 ? `${startVal}:00` : startVal);
    fd.append("node_id", $("upl-node-id").value.trim() || "phone_ceiling");
    fd.append("location_tag", $("upl-location").value || "ceiling");

    const headers = {};
    const token = $("upl-token").value.trim();
    if (token) headers["X-HAM-Token"] = token;

    const res = await fetch("/api/ingest/upload", { method: "POST", headers, body: fd });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `HTTP ${res.status}`);
    }
    const data = await res.json();
    $("upl-status-text").textContent = `导入完成：节点 ${data.node_id} 共提取 ${data.imported_count} 条超标事件`;
    showToast(`音频分析完成，新增 ${data.imported_count} 条存证事件`, "success");
    fileInput.value = "";
    await refreshAll();
  } catch (err) {
    $("upl-status-text").textContent = `导入失败：${err.message}`;
    showToast(`上传导入失败: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

function initUploadDefaultTime() {
  const inp = $("upl-start-time");
  if (!inp || inp.value) return;
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const pad = (n) => String(n).padStart(2, "0");
  inp.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T23:00`;
}

let lastKnownSavedEvents = null;

async function loadMonitorStatus() {
  try {
    const st = await apiFetch("/api/monitor/status");
    const dot = $("monitor-gate-dot");
    const title = $("monitor-gate-title");
    const meta = $("monitor-gate-meta");
    const btnPause = $("btn-pause-30m");
    const btnResume = $("btn-resume-now");
    if (!dot || !title || !meta) return;

    if (st.is_paused) {
      dot.className = "live-dot danger";
      title.textContent = "已暂停录证（临睡免打扰）";
      meta.textContent = `至 ${formatShortTime(st.paused_until)} 自动恢复${st.pause_reason ? ` · ${st.pause_reason}` : ""}`;
      btnPause.classList.add("hidden");
      btnResume.classList.remove("hidden");
    } else {
      btnPause.classList.remove("hidden");
      btnResume.classList.add("hidden");
      const statusLabel = {
        running: "正常监测中（夜间实时收音）",
        standby_outside_schedule: "白天待机中（已释放麦克风）",
        device_error_retrying: "麦克风断开 · 自动重试中",
        stalled_no_audio: "音频流超时 · 自愈中",
        stopped: "上次值守已结束",
      }[st.heartbeat_status] || "监测未上报心跳";
      dot.className = "live-dot" + (st.heartbeat_status === "device_error_retrying" || st.heartbeat_status === "stalled_no_audio" ? " danger" : "");
      title.textContent = statusLabel;
      const parts = [];
      if (st.low_baseline_dbfs !== null && st.high_baseline_dbfs !== null) {
        parts.push(`底噪 ${st.low_baseline_dbfs}/${st.high_baseline_dbfs} dBFS`);
      }
      if (st.period_max_low_delta_db !== null && st.period_max_high_delta_db !== null) {
        parts.push(`最大Δ +${st.period_max_low_delta_db}/+${st.period_max_high_delta_db} dB`);
      }
      if (st.near_miss_blocks > 0) {
        parts.push(`准超标 ${st.near_miss_blocks} 帧`);
      }
      if (st.heartbeat_timestamp) {
        parts.push(`心跳 ${formatShortTime(st.heartbeat_timestamp)}`);
      }
      meta.textContent = parts.length ? parts.join(" · ") : "等待 daemon 写入心跳";
    }

    if (lastKnownSavedEvents !== null && st.saved_events > lastKnownSavedEvents) {
      await Promise.all([loadOverview(), loadMultiDayHeatmap(), loadEvents()]);
    }
    lastKnownSavedEvents = st.saved_events;
  } catch {
    // Keep non-blocking
  }
}

async function setMonitorPause(minutes) {
  try {
    await apiFetch("/api/monitor/pause", {
      method: "POST",
      body: JSON.stringify({
        minutes,
        reason: minutes > 0 ? "临睡前本户活动免打扰" : "",
      }),
    });
    showToast(minutes > 0 ? `已暂停录证 ${minutes} 分钟，到点自动恢复` : "已立即恢复声学监测录证", "success");
    await loadMonitorStatus();
  } catch (err) {
    showToast(`设置暂停状态失败: ${err.message}`, "error");
  }
}

async function loadMultiDayHeatmap() {
  const wrap = $("heatmap-wrap");
  const sub = $("heatmap-summary-sub");
  if (!wrap) return;
  try {
    const hm = await apiFetch("/api/analytics/heatmap?days=14");
    if (sub) {
      sub.textContent = hm.active_days
        ? `近 ${hm.active_days} 天共 ${hm.total_events} 次（确认楼上 ${hm.upstairs_confirmed_count} 次）· 最高发 ${hm.peak_hour_label} · 外部互证 ${hm.corroboration_count} 次`
        : "暂无跨天记录，连续运行多晚后自动呈现夜间复现热力图";
    }
    if (!hm.rows.length) {
      wrap.innerHTML = `<div class="empty-state" style="padding:18px"><p>暂无跨天复现数据。</p></div>`;
      return;
    }

    const headHours = hm.hours_order.map((h) => `<th class="mono">${String(h).padStart(2, "0")}</th>`).join("");
    const bodyRows = hm.rows
      .map((row) => {
        const cellsHtml = row.cells
          .map((c) => {
            const lvl = c.count === 0 ? "" : c.count === 1 ? "lvl-1" : c.count <= 3 ? "lvl-2" : c.count <= 6 ? "lvl-3" : "lvl-4";
            const tip = `${row.date} ${c.label}: ${c.count} 次${c.count > 0 ? ` (最高 +${c.max_delta_db} dB)` : ""}`;
            return `<td class="hm-cell mono ${lvl}" title="${escapeHtml(tip)}">${c.count > 0 ? c.count : ""}</td>`;
          })
          .join("");
        return `
          <tr>
            <td><button type="button" class="heatmap-date-btn mono" data-hm-date="${row.date}">${row.date}</button></td>
            ${cellsHtml}
          </tr>
        `;
      })
      .join("");

    wrap.innerHTML = `
      <table class="heatmap-table">
        <thead>
          <tr><th class="hm-date-col">日期 / 时段</th>${headHours}</tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    `;

    wrap.querySelectorAll("button[data-hm-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedDate = btn.dataset.hmDate;
        $("global-date-select").value = state.selectedDate;
        refreshAll();
      });
    });
  } catch {
    wrap.innerHTML = `<div class="empty-state" style="padding:18px"><p>热力图加载失败。</p></div>`;
  }
}

async function copyMultiDaySummary() {
  try {
    const res = await apiFetch("/api/reports/summary?days=14");
    await navigator.clipboard.writeText(res.markdown);
    showToast(`已复制 ${res.date_range} 一页纸脱敏维权摘要`, "success");
  } catch (err) {
    showToast(`复制摘要失败: ${err.message}`, "error");
  }
}

async function refreshAll() {
  await Promise.all([
    loadOverview(),
    loadMonitorStatus(),
    loadMultiDayHeatmap(),
    loadEvents(),
    loadCorroborations(),
    loadCorrelateAndConfig(),
  ]);
}

function bindEvents() {
  document.querySelector(".rail-nav").addEventListener("click", (e) => {
    const btn = e.target.closest(".rail-item");
    if (btn && btn.dataset.tab) switchTab(btn.dataset.tab);
  });

  $("btn-open-cmd").addEventListener("click", openCommandPalette);
  $("cmd-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "cmd-backdrop") closeCommandPalette();
  });
  $("cmd-input").addEventListener("input", (e) => renderCommandList(e.target.value));

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if ($("cmd-backdrop").classList.contains("hidden")) openCommandPalette();
      else closeCommandPalette();
      return;
    }
    if (e.key === "Escape") {
      closeCommandPalette();
      closeEvidenceDrawer();
      return;
    }
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !$("cmd-backdrop").classList.contains("hidden")) {
      return;
    }
    const drawerOpen = $("evidence-drawer").classList.contains("open");
    const activePlayer = drawerOpen ? drawerABPlayer : state.activeTab === "evidence" ? vaultABPlayer : null;
    if (!activePlayer) return;

    const k = e.key.toLowerCase();
    if (e.code === "Space") {
      e.preventDefault();
      activePlayer.togglePlay();
    } else if (k === "m") {
      e.preventDefault();
      activePlayer.toggleMode();
    } else if (k === "t") {
      e.preventDefault();
      activePlayer.jumpToTrigger();
    } else if (!drawerOpen && (k === "j" || k === "k") && state.events.length > 1) {
      e.preventDefault();
      const idx = state.events.findIndex((ev) => ev.event_id === state.selectedEventId);
      const nextIdx = k === "j"
        ? Math.min(state.events.length - 1, Math.max(0, idx + 1))
        : Math.max(0, idx - 1);
      selectVaultEvent(state.events[nextIdx].event_id);
    }
  });

  $("btn-close-drawer").addEventListener("click", closeEvidenceDrawer);
  $("drawer-scrim").addEventListener("click", closeEvidenceDrawer);

  vaultABPlayer = createSeamlessABPlayer({
    desensTrackId: "vault-audio-track-desens",
    rawTrackId: "vault-audio-track-raw",
    playBtnId: "vault-ab-play",
    scrubberId: "vault-ab-scrubber",
    timeId: "vault-ab-time",
    jumpBtnId: "vault-ab-jump",
    speedBtnId: "vault-ab-speed",
    desensBtnId: "btn-audio-desens",
    rawBtnId: "btn-audio-raw",
    hintId: "audio-mode-hint",
    canvasId: "waveform-canvas",
    desensHint: "≤250 Hz 脱敏（已自动响度增强 · 切换共享进度不断流）",
    rawHint: "警告：本地原始无损音频（仅限个人核实，严禁外发）",
    getWf: () => state.waveformData,
    setRatio: (r) => { state.playheadRatio = r; },
  });

  drawerABPlayer = createSeamlessABPlayer({
    desensTrackId: "drw-audio-track-desens",
    rawTrackId: "drw-audio-track-raw",
    playBtnId: "drw-ab-play",
    scrubberId: "drw-ab-scrubber",
    timeId: "drw-ab-time",
    jumpBtnId: "drw-ab-jump",
    speedBtnId: "drw-ab-speed",
    desensBtnId: "drw-audio-desens",
    rawBtnId: "drw-audio-raw",
    hintId: "drw-audio-hint",
    canvasId: "drawer-waveform-canvas",
    desensHint: "≤250 Hz 脱敏（自动响度增强）",
    rawHint: "本地原件（严禁外发）",
    getWf: () => state.drawerWaveformData,
    setRatio: (r) => { state.drawerPlayheadRatio = r; },
  });

  $("btn-batch-all").addEventListener("click", () => {
    state.events.forEach((ev) => state.selectedIds.add(ev.event_id));
    document.querySelectorAll(".vault-check").forEach((cb) => { cb.checked = true; });
    syncBatchBar();
  });
  $("btn-batch-unverified").addEventListener("click", () => {
    state.selectedIds.clear();
    state.events.forEach((ev) => {
      if (!ev.human_review.verified) state.selectedIds.add(ev.event_id);
    });
    document.querySelectorAll(".vault-check").forEach((cb) => {
      cb.checked = state.selectedIds.has(cb.dataset.checkId);
    });
    syncBatchBar();
  });
  $("btn-batch-clear").addEventListener("click", () => {
    state.selectedIds.clear();
    document.querySelectorAll(".vault-check").forEach((cb) => { cb.checked = false; });
    syncBatchBar();
  });
  $("btn-batch-self").addEventListener("click", () => runBatchReview("self_noise", "self_household", "批量复核：本户日常活动误触"));
  $("btn-batch-street").addEventListener("click", () => runBatchReview("street_traffic", "outdoor", "批量复核：窗外环境声"));
  $("btn-batch-upstairs").addEventListener("click", () => runBatchReview(null, "upstairs", null));

  $("btn-quick-self-next").addEventListener("click", async () => {
    if (!state.selectedEventId) return;
    const idx = state.events.findIndex((e) => e.event_id === state.selectedEventId);
    const nextEvent = state.events[idx + 1] || state.events[idx - 1] || null;
    const nextId = nextEvent ? nextEvent.event_id : null;
    await saveReviewFor(
      state.selectedEventId,
      true,
      "self_noise",
      "self_household",
      $("rev-notes").value || "本户日常活动误触",
      "btn-quick-self-next"
    );
    if (nextId && state.events.some((e) => e.event_id === nextId)) {
      selectVaultEvent(nextId);
    }
  });

  const copySha = async (elId) => {
    const sha = $(elId).textContent;
    if (!sha) return;
    try {
      await navigator.clipboard.writeText(sha);
      showToast("已复制原始 FLAC SHA-256 摘要", "success");
    } catch {
      showToast("复制失败，请手动选中复制", "error");
    }
  };
  $("btn-copy-sha").addEventListener("click", () => copySha("ins-sha256"));
  $("drw-copy-sha").addEventListener("click", () => copySha("drw-sha256"));

  $("review-form").addEventListener("submit", (e) => {
    e.preventDefault();
    saveReviewFor(
      state.selectedEventId,
      $("rev-verified").checked,
      $("rev-label").value,
      $("rev-direction").value,
      $("rev-notes").value,
      "btn-save-review"
    );
  });

  $("drawer-review-form").addEventListener("submit", (e) => {
    e.preventDefault();
    saveReviewFor(
      state.drawerEventId,
      $("drw-rev-verified").checked,
      $("drw-rev-label").value,
      $("drw-rev-direction").value,
      $("drw-rev-notes").value,
      "drw-save-review"
    );
  });

  $("global-date-select").addEventListener("change", (e) => {
    state.selectedDate = e.target.value;
    refreshAll();
  });
  $("filter-band").addEventListener("change", loadEvents);
  $("filter-verified").addEventListener("change", loadEvents);
  $("filter-label").addEventListener("change", loadEvents);
  $("filter-direction").addEventListener("change", loadEvents);
  $("btn-verify-chain-top").addEventListener("click", handleVerifyChain);
  $("corroboration-form").addEventListener("submit", handleAddCorroboration);
  $("export-form").addEventListener("submit", (e) => { e.preventDefault(); triggerShareExport(); });
  $("upload-form").addEventListener("submit", handleAudioUpload);
  $("btn-topbar-export").addEventListener("click", () => { switchTab("export"); triggerShareExport(); });
  $("btn-goto-evidence").addEventListener("click", () => switchTab("evidence"));
  $("btn-refresh-correlate").addEventListener("click", loadCorrelateAndConfig);
  $("btn-refresh-now").addEventListener("click", async () => {
    await refreshAll();
    showToast("已刷新最新监测状态与存证列表", "success");
  });
  $("btn-pause-30m").addEventListener("click", () => setMonitorPause(30));
  $("btn-resume-now").addEventListener("click", () => setMonitorPause(0));
  $("btn-copy-narrative").addEventListener("click", copyMultiDaySummary);

  const runStorageCleanup = async (purgeFp) => {
    try {
      const res = await apiFetch("/api/storage/cleanup", {
        method: "POST",
        body: JSON.stringify({
          purge_exports: true,
          purge_raw: true,
          purge_false_positives: purgeFp,
        }),
      });
      showToast(
        `已清理 ${res.removed_files} 个临时/导出文件及 ${res.purged_false_positive_events} 条误报音频，释放 ${res.reclaimed_mb} MB`,
        "success"
      );
      await loadCorrelateAndConfig();
    } catch (err) {
      showToast(`清理失败: ${err.message}`, "error");
    }
  };
  $("btn-clean-deriv").addEventListener("click", () => runStorageCleanup(false));
  $("btn-clean-fp").addEventListener("click", () => runStorageCleanup(true));

  $("exp-cutoff").addEventListener("input", (e) => { $("exp-cutoff-val").textContent = `${e.target.value} Hz`; });
  $("exp-include-audio").addEventListener("change", (e) => { $("cutoff-slider-wrap").style.opacity = e.target.checked ? "1" : "0.45"; });
}

async function bootstrap() {
  initTheme();
  initUploadDefaultTime();
  bindEvents();
  try {
    await loadTaxonomy();
    await refreshAll();
  } catch (err) {
    showToast(`初始化连接失败: ${err.message}`, "error");
  }
  setInterval(() => {
    if (!document.hidden) loadMonitorStatus();
  }, 15000);
}

bootstrap();
