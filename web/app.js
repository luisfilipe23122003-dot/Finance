(() => {
  "use strict";

  const CFG = window.APP_CONFIG || {};
  const PAGE_SIZE = 50;
  const MESES_CURTOS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  const ALL_PMS = ["CREDITO", "DEBITO", "PIX", "BOLETO"];

  const CAT_COLORS = {
    FIXO: "#60a5fa",
    LAZER: "#f472b6",
    OUTROS: "#94a3b8",
    TRANSPORTE: "#fbbf24",
    ALIMENTACAO: "#fb923c",
    SAUDE: "#34d399",
    MERCADO: "#2dd4bf",
    INVESTIMENTO: "#818cf8",
    PATRIMONIO: "#38bdf8",
    FATURA_CARTAO: "#64748b",
    TRANSFERENCIA_INTERNA: "#94a3b8",
    SALARIO: "#10b981",
    ESTORNO: "#22d3ee",
    EXTRA: "#a3e635",
    RETIRADA: "#c084fc",
    PENDENTE: "#f59e0b",
  };

  const ASSET_META = {
    MOTO: { label: "Moto", pill: "veh", defaultMode: "dep", defaultRate: 6, depreciable: true, hint: "Sugestão baixa base: 6% a.a. de desvalorização." },
    CARRO: { label: "Carro", pill: "veh", defaultMode: "dep", defaultRate: 8, depreciable: true, hint: "Sugestão baixa base: 8% a.a. de desvalorização." },
    CASA: { label: "Casa", pill: "prop", defaultMode: "fix", defaultRate: 0, depreciable: false, hint: "Imóveis costumam ficar em 0% ou valorizar (ex.: 3% a.a.)." },
    APARTAMENTO: { label: "Apartamento", pill: "prop", defaultMode: "fix", defaultRate: 0, depreciable: false, hint: "Imóveis costumam ficar em 0% ou valorizar (ex.: 3% a.a.)." },
    EQUIPAMENTO: { label: "Equipamento", pill: "veh", defaultMode: "dep", defaultRate: 12, depreciable: true, hint: "Ex.: PC, notebook, ferramentas (~12% a.a.)." },
    OUTRO: { label: "Outro bem", pill: "", defaultMode: "dep", defaultRate: 5, depreciable: true, hint: "Sugestão conservadora: 5% a.a." },
    INVESTIMENTO: { label: "Investimento", pill: "inv", defaultMode: "fix", defaultRate: 0, depreciable: false, hint: "Deixe 0% para saldo exato (base + aportes − resgates), ou defina % a.a. para estimar rendimentos." },
    DIVIDA: { label: "Dívida", pill: "debt", defaultMode: "fix", defaultRate: 0, depreciable: false, hint: "Saldo devedor atual subtraído do Patrimônio Líquido." },
  };

  let sb = null;
  const state = {
    session: null,
    activeTab: "resumo",
    categories: [],
    catById: {},
    catByCode: {},
    monthly: [],
    byCat: [],
    pending: [],
    rules: [],
    batches: [],
    invTxs: [],
    assets: [],
    assetsTableReady: true,
    v7SchemaReady: true,
    patAssetFilter: "all",
    showAllUnlinked: false,
    showHistoricalUnlinked: false,
    selectedMonth: "",
    txMonthInitialized: false,
    range: 0,
    saldoMode: "livre",
    chartType: "saldo",
    filterCats: new Set(),
    filterPms: new Set(),
    txRows: [],
    txOffset: 0,
    txHasMore: false,
    showRules: false,
    patInvSource: localStorage.getItem("fi_pat_inv_src") || "extrato",
    patRateMode: localStorage.getItem("fi_pat_rate_mode") || "bem",
    patBaseDepPct: Number(localStorage.getItem("fi_pat_base_dep") ?? "6"),
    patYieldPct: Number(localStorage.getItem("fi_pat_yield") ?? "10"),
    patContribOverride: localStorage.getItem("fi_pat_contrib") || "",
    patHorizon: "hist",
    settings: {
      investments_onboarding_done: false,
      investments_cutoff_date: null,
    },
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtBRL(cents, withSign = false) {
    const val = Number(cents || 0) / 100;
    const abs = Math.abs(val).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (withSign) {
      if (val > 0) return `+R$ ${abs}`;
      if (val < 0) return `-R$ ${abs}`;
      return "R$ 0,00";
    }
    return `${val < 0 ? "-" : ""}R$ ${abs}`;
  }

  function fmtCompactBRL(cents) {
    const val = Number(cents || 0) / 100;
    const abs = Math.abs(val);
    const sign = val < 0 ? "-" : "";
    if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(".", ",")}M`;
    if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1).replace(".", ",")}k`;
    return `${sign}${abs.toFixed(0)}`;
  }

  function fmtMonth(ym) {
    if (!ym || !ym.includes("-")) return ym || "";
    const [y, m] = ym.split("-");
    return `${MESES_CURTOS[Number(m) - 1]}/${y.slice(2)}`;
  }

  function fmtDateBR(iso) {
    if (!iso) return "";
    const [y, m, d] = iso.slice(0, 10).split("-");
    return `${d}/${m}/${y}`;
  }

  function todayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function lastDayOfMonthISO(ym) {
    const [y, m] = ym.split("-").map(Number);
    return `${y}-${String(m).padStart(2, "0")}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  }

  function addMonthsYM(ym, add) {
    const [y, m] = ym.split("-").map(Number);
    const total = y * 12 + (m - 1) + add;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  }

  function msOfISO(iso) {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }

  function calcWeekStart(isoDate) {
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const day = dt.getUTCDay();
    dt.setUTCDate(dt.getUTCDate() + (day === 0 ? -6 : 1 - day));
    return dt.toISOString().slice(0, 10);
  }

  function parseDecimalBR(val) {
    return parseFloat(String(val ?? "").replace(",", "."));
  }

  function depFromMode(mode, rawMag) {
    const mag = Math.abs(parseDecimalBR(rawMag || "0") || 0);
    if (mode === "dep") return Math.min(95, mag);
    if (mode === "app") return -Math.min(500, mag);
    return 0;
  }

  async function sha256Hex(text) {
    const buf = new TextEncoder().encode(text);
    const hash = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function getTransferCatId() {
    return state.catByCode.TRANSFERENCIA_INTERNA?.id || "";
  }

  function getAssetCatId() {
    return state.catByCode.PATRIMONIO?.id || "";
  }

  function getInvCatId() {
    return state.catByCode.INVESTIMENTO?.id || "";
  }

  function getInvAssets() {
    return state.assets
      .filter((a) => a.asset_type === "INVESTIMENTO")
      .sort((a, b) => (a.name || "").localeCompare(b.name || "", "pt-BR"));
  }

  function getAssetById(id) {
    return id ? state.assets.find((a) => a.id === id) || null : null;
  }

  function getInvBase(asset) {
    const mode = asset?.calc_mode === "ledger" ? "ledger" : "snapshot";
    const acq = asset?.acquisition_date || todayISO();
    const paid = Number(asset?.purchase_value_cents || 0);
    if (mode === "ledger") {
      return { mode, acq, baseDate: acq, baseValueC: paid, hasSnap: false };
    }
    const hasSnap = asset?.current_value_cents != null && Number(asset.current_value_cents) >= 0;
    const snapDate = asset?.valuation_date && asset.valuation_date >= acq ? asset.valuation_date : acq;
    return {
      mode,
      acq,
      baseDate: hasSnap ? snapDate : acq,
      baseValueC: hasSnap ? Number(asset.current_value_cents) : paid,
      hasSnap,
    };
  }

  function txCountsForInvBase(txDate, mode, baseDate) {
    if (!txDate || !baseDate) return false;
    return mode === "ledger" ? txDate >= baseDate : txDate > baseDate;
  }

  function getInvestmentStats(asset, refISO) {
    const base = getInvBase(asset);
    const linkedTxs = state.invTxs
      .filter((tx) => tx.patrimonio_asset_id && tx.patrimonio_asset_id === asset.id)
      .sort((a, b) => (a.tx_date < b.tx_date ? 1 : a.tx_date > b.tx_date ? -1 : 0));

    let aportesPosBaseC = 0;
    let resgatesPosBaseC = 0;
    let countApplied = 0;
    let countBeforeBase = 0;
    const rate = Math.max(-5, Math.min(0.95, getEffectiveDepPct(asset) / 100));

    if (refISO < base.acq) {
      linkedTxs.forEach((tx) => {
        if (!txCountsForInvBase(tx.tx_date, base.mode, base.baseDate)) countBeforeBase += 1;
      });
      return {
        ...base,
        principalC: 0,
        estC: 0,
        yieldEstC: 0,
        aportesPosBaseC: 0,
        resgatesPosBaseC: 0,
        countTotal: linkedTxs.length,
        countApplied: 0,
        countBeforeBase,
        linkedTxs,
      };
    }

    if (base.mode === "snapshot" && refISO < base.baseDate) {
      const span = msOfISO(base.baseDate) - msOfISO(base.acq);
      const frac = span > 0 ? (msOfISO(refISO) - msOfISO(base.acq)) / span : 1;
      const paid = Number(asset.purchase_value_cents || 0);
      const interp = Math.round(paid + (base.baseValueC - paid) * frac);
      linkedTxs.forEach((tx) => {
        if (!txCountsForInvBase(tx.tx_date, base.mode, base.baseDate)) countBeforeBase += 1;
      });
      return {
        ...base,
        principalC: interp,
        estC: interp,
        yieldEstC: 0,
        aportesPosBaseC: 0,
        resgatesPosBaseC: 0,
        countTotal: linkedTxs.length,
        countApplied: 0,
        countBeforeBase,
        linkedTxs,
      };
    }

    const baseYears = Math.max(0, (msOfISO(refISO) - msOfISO(base.baseDate)) / (365.25 * 86400000));
    let estFloat = base.baseValueC * (rate === 0 ? 1 : Math.pow(1 - rate, baseYears));

    linkedTxs.forEach((tx) => {
      if (!txCountsForInvBase(tx.tx_date, base.mode, base.baseDate)) {
        countBeforeBase += 1;
        return;
      }
      if (tx.tx_date > refISO) return;
      const deltaC = -Number(tx.amount_cents || 0); // aporte (OUT, <0) => +, resgate (IN, >0) => -
      if (deltaC >= 0) aportesPosBaseC += deltaC;
      else resgatesPosBaseC += -deltaC;
      countApplied += 1;
      const txYears = Math.max(0, (msOfISO(refISO) - msOfISO(tx.tx_date)) / (365.25 * 86400000));
      estFloat += deltaC * (rate === 0 ? 1 : Math.pow(1 - rate, txYears));
    });

    const principalC = Math.round(base.baseValueC + aportesPosBaseC - resgatesPosBaseC);
    const estC = Math.round(estFloat);
    return {
      ...base,
      principalC,
      estC,
      yieldEstC: estC - principalC,
      aportesPosBaseC,
      resgatesPosBaseC,
      countTotal: linkedTxs.length,
      countApplied,
      countBeforeBase,
      linkedTxs,
    };
  }

  function getInvCutoffDate() {
    if (state.settings?.investments_cutoff_date) return String(state.settings.investments_cutoff_date).slice(0, 10);
    const local = localStorage.getItem("fi_inv_cutoff_date");
    if (local) return local.slice(0, 10);
    const invAssets = getInvAssets();
    if (!invAssets.length) return null;
    const dates = invAssets.map((a) => getInvBase(a).baseDate).filter(Boolean).sort();
    return dates.length ? dates[0].slice(0, 10) : null;
  }

  function isTxAfterInvCutoff(txDate) {
    const cutoff = getInvCutoffDate();
    if (!cutoff || !txDate) return false;
    return String(txDate).slice(0, 10) > cutoff;
  }

  function getUnlinkedInvTxs() {
    if (!state.v7SchemaReady) return [];
    const invAssets = getInvAssets();
    if (!invAssets.length) return [];
    const cutoff = getInvCutoffDate();
    if (!cutoff) return [];
    return state.invTxs.filter((tx) => !tx.patrimonio_asset_id && String(tx.tx_date || "").slice(0, 10) > cutoff);
  }

  function getHistoricalUnlinkedInvTxs() {
    if (!state.v7SchemaReady) return [];
    const cutoff = getInvCutoffDate();
    if (!cutoff) return state.invTxs.filter((tx) => !tx.patrimonio_asset_id);
    return state.invTxs.filter((tx) => !tx.patrimonio_asset_id && String(tx.tx_date || "").slice(0, 10) <= cutoff);
  }

  function findRuleDefaultInvAssetId(tx) {
    if (!tx || !state.v7SchemaReady) return "";
    const hay = `${tx.clean_merchant || ""} ${tx.raw_description || ""}`.toUpperCase();
    for (const r of state.rules) {
      if (!r.active || !r.default_asset_id) continue;
      if (!getAssetById(r.default_asset_id)) continue;
      const pat = String(r.pattern || "").toUpperCase();
      if (!pat) continue;
      if (r.match_type === "EXACT" && hay.trim() === pat) return r.default_asset_id;
      if (r.match_type === "STARTS_WITH" && hay.trim().startsWith(pat)) return r.default_asset_id;
      if (hay.includes(pat)) return r.default_asset_id;
    }
    return "";
  }

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add("hidden"), 3400);
  }

  function showAuthError(msg) {
    const el = $("auth-error");
    el.textContent = msg;
    el.classList.toggle("hidden", !msg);
  }

  // ---------------- Boot & Auth ----------------
  function initClient() {
    if (!window.supabase?.createClient) {
      showAuthError("Erro ao carregar supabase-js via CDN. Verifique a conexão.");
      return false;
    }
    if (!CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY || CFG.SUPABASE_ANON_KEY.includes("COLE_AQUI")) {
      showAuthError("Preencha SUPABASE_ANON_KEY em web/config.js (chave pública anon ou publishable).");
      return false;
    }
    sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    return true;
  }

  async function fetchAllRows(buildQuery) {
    const out = [];
    let from = 0;
    const step = 1000;
    while (true) {
      const { data, error } = await buildQuery().range(from, from + step - 1);
      if (error) throw error;
      if (!data || data.length === 0) break;
      out.push(...data);
      if (data.length < step) break;
      from += step;
    }
    return out;
  }

  async function loadAppSettings() {
    const uid = state.session?.user?.id;
    const defaults = { investments_onboarding_done: false, investments_cutoff_date: null };
    if (!uid) return defaults;
    try {
      let res = await sb
        .from("app_settings")
        .select("id,user_id,investments_onboarding_done,investments_cutoff_date")
        .eq("user_id", uid)
        .maybeSingle();
      if (res.error) {
        res = await sb
          .from("app_settings")
          .select("id,user_id,investments_onboarding_done,investments_cutoff_date")
          .eq("id", 1)
          .maybeSingle();
      }
      if (res.error || !res.data) return defaults;
      return {
        investments_onboarding_done: Boolean(res.data.investments_onboarding_done),
        investments_cutoff_date: res.data.investments_cutoff_date || null,
      };
    } catch (err) {
      console.warn("app_settings indisponível:", err?.message || err);
      return defaults;
    }
  }

  async function saveAppSettings({ investments_onboarding_done, investments_cutoff_date }) {
    const uid = state.session?.user?.id;
    if (!uid) throw new Error("Sessão inválida.");
    const payload = {
      id: 1,
      user_id: uid,
      investments_onboarding_done: Boolean(investments_onboarding_done),
      investments_cutoff_date: investments_cutoff_date || null,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await sb
      .from("app_settings")
      .upsert(payload, { onConflict: "id" })
      .select("id,user_id,investments_onboarding_done,investments_cutoff_date")
      .single();
    if (error) {
      if (error.code === "42501") {
        throw new Error("Permissão negada (RLS 42501) em app_settings. Verifique se a linha id=1 pertence ao seu user_id.");
      }
      throw error;
    }
    state.settings = {
      investments_onboarding_done: Boolean(data.investments_onboarding_done),
      investments_cutoff_date: data.investments_cutoff_date || null,
    };
    return state.settings;
  }

  async function loadDashboardData() {
    $("topbar-subtitle").textContent = "Sincronizando Supabase...";
    try {
      const fetchInvTxs = async () => {
        try {
          const rows = await fetchAllRows(() =>
            sb
              .from("transactions")
              .select("id,tx_date,amount_cents,direction,clean_merchant,raw_description,obs,payment_method,category_id,kind,patrimonio_asset_id")
              .eq("kind", "INVESTMENT")
              .eq("duplicate_status", "UNIQUE")
              .order("tx_date", { ascending: false })
          );
          return { rows, v7Ready: true };
        } catch (invErr) {
          const msg = String(invErr?.message || "").toLowerCase();
          if (invErr?.code === "42703" || msg.includes("patrimonio_asset_id") || msg.includes("does not exist") || msg.includes("schema cache")) {
            const rows = await fetchAllRows(() =>
              sb
                .from("transactions")
                .select("id,tx_date,amount_cents,direction,clean_merchant,raw_description,obs,payment_method,category_id,kind")
                .eq("kind", "INVESTMENT")
                .eq("duplicate_status", "UNIQUE")
                .order("tx_date", { ascending: false })
            );
            return { rows, v7Ready: false };
          }
          throw invErr;
        }
      };

      const fetchMonthly = async () => {
        try {
          return await fetchAllRows(() => sb.from("v_monthly_summary").select("*").order("month_key", { ascending: true }));
        } catch (mErr) {
          const rows = await fetchAllRows(() => sb.from("v_monthly_summary").select("*").order("month_start", { ascending: true }));
          return rows.map((r) => ({ ...r, month_key: r.month_key || String(r.month_start || "").slice(0, 7) }));
        }
      };

      const [categories, monthly, byCat, pending, rules, batchesResp, invResp, settings] = await Promise.all([
        fetchAllRows(() => sb.from("categories").select("*").order("display_name")),
        fetchMonthly(),
        fetchAllRows(() => sb.from("v_monthly_by_category").select("*")),
        fetchAllRows(() =>
          sb
            .from("transactions")
            .select("*")
            .eq("needs_review", true)
            .eq("duplicate_status", "UNIQUE")
            .order("tx_date", { ascending: false })
        ),
        fetchAllRows(() => sb.from("categorization_rules").select("*").order("priority", { ascending: true })),
        sb.from("import_batches").select("*").order("created_at", { ascending: false }).limit(20),
        fetchInvTxs(),
        loadAppSettings(),
      ]);
      state.settings = settings;
      const invTxs = invResp.rows;
      state.v7SchemaReady = invResp.v7Ready;

      if (batchesResp.error) throw batchesResp.error;

      try {
        const assets = await fetchAllRows(() =>
          sb
            .from("patrimonio_assets")
            .select("*")
            .eq("is_active", true)
            .order("asset_type", { ascending: true })
            .order("name", { ascending: true })
        );
        state.assets = assets;
        state.assetsTableReady = true;
      } catch (assetErr) {
        console.warn("patrimonio_assets indisponível:", assetErr.message);
        state.assets = [];
        state.assetsTableReady = false;
      }

      state.categories = categories;
      state.catById = Object.fromEntries(categories.map((c) => [c.id, c]));
      state.catByCode = Object.fromEntries(categories.map((c) => [c.code, c]));
      state.monthly = monthly;
      state.byCat = byCat;
      state.pending = pending;
      state.rules = rules;
      state.batches = batchesResp.data || [];
      state.invTxs = invTxs;

      if (!state.selectedMonth || !monthly.some((m) => m.month_key === state.selectedMonth)) {
        state.selectedMonth = monthly.length ? monthly[monthly.length - 1].month_key : "";
      }

      populateSelects();
      renderAll();
      await loadTransactions(true);

      const totTx = monthly.reduce((acc, m) => acc + Number(m.total_tx || 0), 0);
      $("topbar-subtitle").textContent = `${monthly.length} meses • ${totTx.toLocaleString("pt-BR")} lançamentos`;
    } catch (err) {
      console.error(err);
      $("topbar-subtitle").textContent = "Erro ao carregar dados";
      showToast(`Erro: ${err.message || "falha ao consultar Supabase"}`);
    }
  }

  function populateSelects() {
    const monthOpts = [...state.monthly]
      .reverse()
      .map((m) => `<option value="${escapeHtml(m.month_key)}">${escapeHtml(fmtMonth(m.month_key))}</option>`)
      .join("");

    $("month-select").innerHTML = monthOpts || `<option value="">Sem dados</option>`;
    $("month-select").value = state.selectedMonth;
    if ($("pat-month-select")) {
      $("pat-month-select").innerHTML = monthOpts || `<option value="">Sem dados</option>`;
      $("pat-month-select").value = state.selectedMonth;
    }
    $("range-select").value = String(state.range);

    const txMonthVal = $("tx-month-filter").value;
    $("tx-month-filter").innerHTML = `<option value="">Todos os meses</option>${monthOpts}`;
    if (!state.txMonthInitialized) {
      $("tx-month-filter").value = state.selectedMonth;
      state.txMonthInitialized = true;
    } else {
      $("tx-month-filter").value = txMonthVal;
    }

    const catOpts = state.categories
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.display_name)}</option>`)
      .join("");

    const txCatVal = $("tx-cat-filter").value;
    $("tx-cat-filter").innerHTML = `<option value="">Todas as categorias</option>${catOpts}`;
    $("tx-cat-filter").value = txCatVal;
    $("m-cat").innerHTML = `<option value="">Sem categoria</option>${catOpts}`;
  }

  // ---------------- Resumo Mensal ----------------
  function getVisibleMonths() {
    if (!state.monthly.length) return [];
    if (state.range === 1) return state.monthly.filter((m) => m.month_key === state.selectedMonth);
    if (state.range === 0) return state.monthly;
    const idx = state.monthly.findIndex((m) => m.month_key === state.selectedMonth);
    const end = idx >= 0 ? idx + 1 : state.monthly.length;
    return state.monthly.slice(Math.max(0, end - state.range), end);
  }

  function hasActiveFilter() {
    return state.filterCats.size > 0 || state.filterPms.size > 0;
  }

  function closeAllDropdowns() {
    ["cats", "pms"].forEach((key) => {
      $(`ms-${key}-panel`)?.classList.add("hidden");
      $(`ms-${key}-btn`)?.setAttribute("aria-expanded", "false");
    });
  }

  function isExpenseRow(r) {
    return (
      r.kind === "EXPENSE" &&
      r.category_code !== "TRANSFERENCIA_INTERNA" &&
      r.category_code !== "PATRIMONIO"
    );
  }

  function renderFilterChips(preserveOptions = false) {
    const usedCats = new Set(state.byCat.filter(isExpenseRow).map((r) => r.category_code));
    const catList = state.categories.filter(
      (c) =>
        c.direction === "OUT" &&
        c.code !== "TRANSFERENCIA_INTERNA" &&
        c.code !== "PATRIMONIO" &&
        usedCats.has(c.code)
    );
    if (usedCats.has("PENDENTE")) catList.push({ code: "PENDENTE", display_name: "Pendente" });

    const catMonthTotals = {};
    const pmMonthTotals = {};
    state.byCat
      .filter((r) => r.month_key === state.selectedMonth && isExpenseRow(r))
      .forEach((r) => {
        const val = Number(r.total_cents || 0);
        catMonthTotals[r.category_code] = (catMonthTotals[r.category_code] || 0) + val;
        pmMonthTotals[r.payment_method] = (pmMonthTotals[r.payment_method] || 0) + val;
      });

    const catBox = $("filter-cat-options");
    const pmBox = $("filter-pm-options");

    if (!preserveOptions || !catBox.children.length) {
      catBox.innerHTML = catList
        .map((c) => {
          const checked = state.filterCats.has(c.code) ? "checked" : "";
          const color = CAT_COLORS[c.code] || "#f97316";
          const val = catMonthTotals[c.code] ? fmtBRL(catMonthTotals[c.code]) : "—";
          return `<label class="ms-option">
            <input type="checkbox" data-cat="${escapeHtml(c.code)}" ${checked} />
            <span class="ms-dot" style="background:${color}"></span>
            <span class="ms-name">${escapeHtml(c.display_name)}</span>
            <span class="ms-val">${val}</span>
          </label>`;
        })
        .join("");
    } else {
      catBox.querySelectorAll("input[data-cat]").forEach((inp) => {
        inp.checked = state.filterCats.has(inp.getAttribute("data-cat"));
      });
    }

    if (!preserveOptions || !pmBox.children.length) {
      pmBox.innerHTML = ALL_PMS.map((pm) => {
        const checked = state.filterPms.has(pm) ? "checked" : "";
        const val = pmMonthTotals[pm] ? fmtBRL(pmMonthTotals[pm]) : "—";
        return `<label class="ms-option">
          <input type="checkbox" data-pm="${escapeHtml(pm)}" ${checked} />
          <span class="ms-name">${escapeHtml(pm)}</span>
          <span class="ms-val">${val}</span>
        </label>`;
      }).join("");
    } else {
      pmBox.querySelectorAll("input[data-pm]").forEach((inp) => {
        inp.checked = state.filterPms.has(inp.getAttribute("data-pm"));
      });
    }

    const catNames = Array.from(state.filterCats).map((code) =>
      code === "PENDENTE" ? "Pendente" : state.catByCode[code]?.display_name || code
    );
    const pmNames = Array.from(state.filterPms);

    $("ms-cats-label").textContent =
      catNames.length === 0 ? "Categorias" : catNames.length === 1 ? catNames[0] : `Categorias (${catNames.length})`;
    $("ms-cats-btn").classList.toggle("has-value", catNames.length > 0);
    $("ms-pms-label").textContent =
      pmNames.length === 0 ? "Meios" : pmNames.length === 1 ? pmNames[0] : `Meios (${pmNames.length})`;
    $("ms-pms-btn").classList.toggle("has-value", pmNames.length > 0);

    const active = hasActiveFilter();
    $("active-filter-bar").classList.toggle("hidden", !active);
    if (active) {
      const parts = [];
      if (catNames.length) parts.push(catNames.join(", "));
      if (pmNames.length) parts.push(pmNames.join(", "));
      $("active-filter-summary").textContent = `Filtro: ${parts.join(" • ")}`;
    }
  }

  function hasV6Summary(mRow) {
    return !!mRow && Object.prototype.hasOwnProperty.call(mRow, "entradas_fluxo_cents");
  }

  function getMonthCashflow(mRow) {
    const rendaC = Number(mRow?.entradas_cents || 0);
    const despC = Number(mRow?.consumo_cents || 0);
    const invLiqC = Number(mRow?.investido_cents || 0);
    const fatC = Number(mRow?.fatura_cents || 0);
    const v6 = hasV6Summary(mRow);
    const resgC = v6 ? Number(mRow.resgates_inv_cents || 0) : Math.max(0, -invLiqC);
    const aporC = v6 ? Number(mRow.aportes_inv_cents || 0) : Math.max(0, invLiqC);
    const vendasC = v6 ? Number(mRow.vendas_bens_cents || 0) : 0;
    const bensCompraC = v6 ? Number(mRow.bens_compra_cents || 0) : Math.max(0, Number(mRow?.bens_cents || 0));
    const entFluxoC = v6 ? Number(mRow.entradas_fluxo_cents || 0) : rendaC + vendasC + resgC;
    const consFluxoC = v6 ? Number(mRow.consumo_fluxo_cents || 0) : despC + bensCompraC;
    const saldoLivC = v6 ? Number(mRow.saldo_livre_cents || 0) : entFluxoC - consFluxoC - aporC;
    const saldoOpC = Number(mRow?.saldo_operacional_cents ?? (rendaC - despC));
    return { v6, rendaC, despC, invLiqC, fatC, resgC, aporC, vendasC, bensCompraC, entFluxoC, consFluxoC, saldoLivC, saldoOpC };
  }

  function renderResumo(preserveFilterOpts = false) {
    renderFilterChips(preserveFilterOpts);
    const mRow = state.monthly.find((m) => m.month_key === state.selectedMonth);
    const filtered = hasActiveFilter();

    if (!mRow) {
      $("hero-value").textContent = "R$ 0,00";
      return;
    }

    const cf = getMonthCashflow(mRow);
    const isLivre = state.saldoMode === "livre";
    const entC = isLivre ? cf.entFluxoC : cf.rendaC;
    const expC = isLivre ? cf.consFluxoC : cf.despC;
    const invDisplayC = isLivre ? cf.aporC : cf.invLiqC;
    const fatC = cf.fatC;

    $("v6-setup-banner").classList.toggle("hidden", cf.v6);

    const monthRows = state.byCat.filter((r) => r.month_key === state.selectedMonth);
    const expFilteredC = monthRows
      .filter(
        (r) =>
          isExpenseRow(r) &&
          (state.filterCats.size === 0 || state.filterCats.has(r.category_code)) &&
          (state.filterPms.size === 0 || state.filterPms.has(r.payment_method))
      )
      .reduce((a, r) => a + Number(r.total_cents || 0), 0);

    const valEl = $("hero-value");
    const badgeEl = $("hero-badge");

    if (filtered) {
      const pct = cf.despC > 0 ? ((expFilteredC / cf.despC) * 100).toFixed(1).replace(".", ",") : "0,0";
      $("hero-label").textContent = `Gastos filtrados • ${fmtMonth(state.selectedMonth)}`;
      valEl.textContent = fmtBRL(expFilteredC);
      valEl.className = "hero-value";
      $("hero-sub").textContent = `${pct}% dos gastos recorrentes (Saldo Livre intacto: ${fmtBRL(cf.saldoLivC, true)})`;
      badgeEl.textContent = `${state.filterCats.size + state.filterPms.size} filtro(s)`;
      badgeEl.className = "pill-badge warn";
    } else {
      const saldoC = isLivre ? cf.saldoLivC : cf.saldoOpC;
      $("hero-label").textContent = `${isLivre ? "Saldo Livre" : "Saldo Operacional"} • ${fmtMonth(state.selectedMonth)}`;
      valEl.textContent = fmtBRL(saldoC, true);
      valEl.className = `hero-value ${saldoC >= 0 ? "pos" : "neg"}`;
      $("hero-sub").textContent = isLivre
        ? "Entradas − Consumo (c/ bens) − Aportes"
        : "Renda − Gastos (sem bens, vendas ou resgates)";
      const rate = entC > 0 ? `${((saldoC / entC) * 100).toFixed(1).replace(".", ",")}%` : "0,0%";
      badgeEl.textContent = `${saldoC >= 0 ? "Sobra" : "Déficit"} ${rate}`;
      badgeEl.className = `pill-badge ${saldoC >= 0 ? "pos" : "neg"}`;
    }

    $("kpi-in-label").textContent = isLivre ? "Entradas" : "Renda";
    $("kpi-in").textContent = fmtBRL(entC);
    const inParts = [];
    if (isLivre) {
      if (cf.resgC > 0 || cf.vendasC > 0) inParts.push(`Renda ${fmtBRL(cf.rendaC)}`);
      if (cf.resgC > 0) inParts.push(`Resg. ${fmtBRL(cf.resgC)}`);
      if (cf.vendasC > 0) inParts.push(`Venda ${fmtBRL(cf.vendasC)}`);
    } else if (cf.resgC > 0 || cf.vendasC > 0) {
      inParts.push("Sem resgates/vendas de bem");
    }
    $("kpi-in-sub").textContent = inParts.join(" + ");
    $("kpi-in-sub").classList.toggle("hidden", inParts.length === 0);

    $("kpi-exp-label").textContent = isLivre ? "Consumo" : "Gastos";
    $("kpi-exp").textContent = fmtBRL(filtered ? expFilteredC : expC);
    const expParts = [];
    if (!filtered) {
      if (isLivre && cf.bensCompraC > 0) expParts.push(`Gastos ${fmtBRL(cf.despC)} + Bens ${fmtBRL(cf.bensCompraC)}`);
      else if (!isLivre && cf.bensCompraC > 0) expParts.push(`Sem bens (${fmtBRL(cf.bensCompraC)})`);
    }
    $("kpi-exp-sub").textContent = expParts.join(" • ");
    $("kpi-exp-sub").classList.toggle("hidden", expParts.length === 0);

    $("kpi-inv-label").textContent = isLivre ? "Investido" : "Inv. líq.";
    $("kpi-inv-tag").textContent = isLivre ? "Aportes" : "Líquido";
    $("kpi-inv-tag").classList.toggle("hidden", !(cf.resgC > 0));
    $("kpi-inv").textContent = fmtBRL(invDisplayC);
    const invSubTxt = isLivre
      ? (cf.resgC > 0 ? `Resg. ${fmtBRL(cf.resgC)} em Entradas` : "")
      : (cf.resgC > 0 ? `Aportes ${fmtBRL(cf.aporC)} − Resg. ${fmtBRL(cf.resgC)}` : "");
    $("kpi-inv-sub").textContent = invSubTxt;
    $("kpi-inv-sub").classList.toggle("hidden", !invSubTxt);

    $("kpi-fat").textContent = fmtBRL(fatC);

    const pendN = state.pending.length;
    $("review-banner").classList.toggle("hidden", pendN === 0);
    $("review-banner-title").textContent =
      pendN === 1 ? "1 lançamento aguarda revisão" : `${pendN} lançamentos aguardam revisão`;
    $("nav-review-badge").textContent = String(pendN);
    $("nav-review-badge").classList.toggle("hidden", pendN === 0);
    $("review-count-pill").textContent = String(pendN);

    renderMonthlyChart();
    renderBreakdowns(monthRows);
    renderMonthlyTable();
  }

  function renderMonthlyChart() {
    const rows = getVisibleMonths();
    const box = $("monthly-chart");
    const legend = $("chart-legend");
    if (!rows.length) {
      box.innerHTML = `<p class="muted small">Sem dados para exibir.</p>`;
      legend.innerHTML = "";
      return;
    }

    const filtered = hasActiveFilter();
    const width = Math.max(340, rows.length * 42);
    const height = 190;
    const padL = 8, padR = 8, padT = 18, padB = 28;
    const innerW = width - padL - padR;
    const innerH = height - padT - padB;
    const slotW = innerW / rows.length;
    let svgBody = "";

    if (state.chartType === "saldo" && !filtered) {
      const isLivre = state.saldoMode === "livre";
      $("chart-title").textContent = isLivre ? "Saldo Livre mês a mês" : "Saldo Operacional mês a mês";
      const vals = rows.map((m) => Number(isLivre ? m.saldo_livre_cents : m.saldo_operacional_cents));
      const maxPos = Math.max(100, ...vals.filter((v) => v > 0));
      const maxNeg = Math.max(0, ...vals.filter((v) => v < 0).map((v) => Math.abs(v)));
      const span = maxPos + maxNeg || 1;
      const zeroY = padT + (maxPos / span) * innerH;

      svgBody += `<line x1="${padL}" y1="${zeroY}" x2="${width - padR}" y2="${zeroY}" stroke="rgba(148,163,184,0.35)" stroke-width="1"/>`;
      rows.forEach((m, i) => {
        const v = vals[i];
        const barW = Math.min(26, slotW * 0.62);
        const x = padL + i * slotW + (slotW - barW) / 2;
        const barH = Math.max(3, (Math.abs(v) / span) * innerH);
        const y = v >= 0 ? zeroY - barH : zeroY;
        const sel = m.month_key === state.selectedMonth;
        svgBody += `<g data-pick-month="${escapeHtml(m.month_key)}" style="cursor:pointer">
          <rect x="${padL + i * slotW}" y="${padT}" width="${slotW}" height="${innerH + padB}" fill="transparent"/>
          <rect x="${x}" y="${y}" width="${barW}" height="${barH}" rx="4" fill="${v >= 0 ? "#10b981" : "#f43f5e"}" opacity="${sel ? "1" : "0.62"}" ${sel ? 'stroke="#fff" stroke-width="1.2"' : ""}/>
          <text x="${padL + i * slotW + slotW / 2}" y="${height - 8}" text-anchor="middle" font-size="9.5" fill="${sel ? "#f97316" : "#94a3b8"}" font-weight="${sel ? "700" : "500"}">${escapeHtml(fmtMonth(m.month_key).slice(0, 3))}</text>
        </g>`;
      });
      legend.innerHTML = `<span><i class="legend-dot" style="background:#10b981"></i>Positivo</span><span><i class="legend-dot" style="background:#f43f5e"></i>Déficit</span>`;
    } else {
      const isLivre = state.saldoMode === "livre";
      $("chart-title").textContent = filtered
        ? "Gastos filtrados mês a mês"
        : isLivre ? "Entradas × Consumo × Aportes" : "Renda × Gastos × Aportes";
      const data = rows.map((m) => {
        if (filtered) {
          const sumF = state.byCat
            .filter(
              (r) =>
                r.month_key === m.month_key &&
                isExpenseRow(r) &&
                (state.filterCats.size === 0 || state.filterCats.has(r.category_code)) &&
                (state.filterPms.size === 0 || state.filterPms.has(r.payment_method))
            )
            .reduce((a, r) => a + Number(r.total_cents || 0), 0);
          return { mk: m.month_key, f: sumF };
        }
        const cf = getMonthCashflow(m);
        return { mk: m.month_key, in: isLivre ? cf.entFluxoC : cf.rendaC, exp: isLivre ? cf.consFluxoC : cf.despC, inv: cf.aporC };
      });
      const maxVal = Math.max(100, ...data.flatMap((d) => (filtered ? [d.f] : [d.in, d.exp, d.inv])));
      const baseY = padT + innerH;
      svgBody += `<line x1="${padL}" y1="${baseY}" x2="${width - padR}" y2="${baseY}" stroke="rgba(148,163,184,0.3)" stroke-width="1"/>`;
      data.forEach((d, i) => {
        const sel = d.mk === state.selectedMonth;
        const cx = padL + i * slotW + slotW / 2;
        if (filtered) {
          const bw = Math.min(26, slotW * 0.6);
          const bh = Math.max(d.f > 0 ? 3 : 0, (d.f / maxVal) * innerH);
          svgBody += `<g data-pick-month="${escapeHtml(d.mk)}" style="cursor:pointer">
            <rect x="${padL + i * slotW}" y="${padT}" width="${slotW}" height="${innerH + padB}" fill="transparent"/>
            <rect x="${cx - bw / 2}" y="${baseY - bh}" width="${bw}" height="${bh}" rx="4" fill="#f97316" opacity="${sel ? "1" : "0.62"}" />
            <text x="${cx}" y="${height - 8}" text-anchor="middle" font-size="9.5" fill="${sel ? "#f97316" : "#94a3b8"}" font-weight="${sel ? "700" : "500"}">${escapeHtml(fmtMonth(d.mk).slice(0, 3))}</text>
          </g>`;
        } else {
          const bw = Math.min(9, (slotW * 0.72) / 3);
          const x0 = cx - bw * 1.5 - 1;
          const op = sel ? "1" : "0.62";
          svgBody += `<g data-pick-month="${escapeHtml(d.mk)}" style="cursor:pointer">
            <rect x="${padL + i * slotW}" y="${padT}" width="${slotW}" height="${innerH + padB}" fill="transparent"/>
            <rect x="${x0}" y="${baseY - (d.in / maxVal) * innerH}" width="${bw}" height="${(d.in / maxVal) * innerH}" rx="2" fill="#10b981" opacity="${op}"/>
            <rect x="${x0 + bw + 1}" y="${baseY - (d.exp / maxVal) * innerH}" width="${bw}" height="${(d.exp / maxVal) * innerH}" rx="2" fill="#f97316" opacity="${op}"/>
            <rect x="${x0 + bw * 2 + 2}" y="${baseY - (d.inv / maxVal) * innerH}" width="${bw}" height="${(d.inv / maxVal) * innerH}" rx="2" fill="#818cf8" opacity="${op}"/>
            <text x="${cx}" y="${height - 8}" text-anchor="middle" font-size="9.5" fill="${sel ? "#f97316" : "#94a3b8"}" font-weight="${sel ? "700" : "500"}">${escapeHtml(fmtMonth(d.mk).slice(0, 3))}</text>
          </g>`;
        }
      });
      legend.innerHTML = filtered
        ? `<span><i class="legend-dot" style="background:#f97316"></i>Consumo filtrado</span>`
        : `<span><i class="legend-dot" style="background:#10b981"></i>Entradas</span><span><i class="legend-dot" style="background:#f97316"></i>Consumo</span><span><i class="legend-dot" style="background:#818cf8"></i>Aportes</span>`;
    }

    box.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">${svgBody}</svg>`;
    box.querySelectorAll("[data-pick-month]").forEach((el) => {
      el.addEventListener("click", () => {
        state.selectedMonth = el.getAttribute("data-pick-month");
        $("month-select").value = state.selectedMonth;
        renderResumo();
      });
    });
  }

  function renderBreakdowns(monthRows) {
    const catMap = {};
    monthRows
      .filter((r) => isExpenseRow(r) && (state.filterPms.size === 0 || state.filterPms.has(r.payment_method)))
      .forEach((r) => {
        if (!catMap[r.category_code]) catMap[r.category_code] = { code: r.category_code, name: r.category_name, cents: 0 };
        catMap[r.category_code].cents += Number(r.total_cents || 0);
      });
    const mRow = state.monthly.find((m) => m.month_key === state.selectedMonth);
    const cfMonth = getMonthCashflow(mRow);
    const includeBens = state.saldoMode === "livre" && !hasActiveFilter() && cfMonth.bensCompraC > 0;
    const catItems = Object.values(catMap);
    if (includeBens) {
      catItems.push({ code: "PATRIMONIO", name: "Bens físicos (Patrimônio)", cents: cfMonth.bensCompraC, infoOnly: true });
    }
    catItems.sort((a, b) => b.cents - a.cents);
    const catTotal = catItems.reduce((a, b) => a + b.cents, 0) || 1;
    $("cat-card-title").textContent = `${state.saldoMode === "livre" ? "Consumo" : "Gastos"} por categoria • ${fmtMonth(state.selectedMonth)}`;
    $("cat-card-sub").textContent = state.filterPms.size
      ? `Meios: ${Array.from(state.filterPms).join(", ")}`
      : includeBens
        ? "Inclui bens comprados no mês • toque nas categorias para filtrar"
        : "Toque em uma barra para filtrar";

    $("cat-bars").innerHTML = catItems.length
      ? catItems
          .map((c) => {
            const pct = (c.cents / catTotal) * 100;
            const color = CAT_COLORS[c.code] || "#f97316";
            if (c.infoOnly) {
              return `<div class="bar-item is-info" title="Bens comprados entram no Consumo do modo Livre">
                <div class="bar-top"><span>${escapeHtml(c.name)}<em class="tag-inline">Bem</em></span><span><strong>${fmtBRL(c.cents)}</strong> <span class="muted">(${pct.toFixed(1).replace(".", ",")}%)</span></span></div>
                <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${color}"></div></div>
              </div>`;
            }
            const dim = state.filterCats.size > 0 && !state.filterCats.has(c.code) ? 'style="opacity:0.42"' : "";
            return `<div class="bar-item" data-toggle-cat="${escapeHtml(c.code)}" ${dim}>
              <div class="bar-top"><span>${escapeHtml(c.name)}</span><span><strong>${fmtBRL(c.cents)}</strong> <span class="muted">(${pct.toFixed(1).replace(".", ",")}%)</span></span></div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${color}"></div></div>
            </div>`;
          })
          .join("")
      : `<p class="muted small">Sem gastos neste recorte.</p>`;

    $("cat-bars").querySelectorAll("[data-toggle-cat]").forEach((el) => {
      el.addEventListener("click", () => {
        const code = el.getAttribute("data-toggle-cat");
        if (state.filterCats.has(code)) state.filterCats.delete(code);
        else state.filterCats.add(code);
        renderResumo(true);
      });
    });

    const pmMap = {};
    monthRows
      .filter((r) => isExpenseRow(r) && (state.filterCats.size === 0 || state.filterCats.has(r.category_code)))
      .forEach((r) => { pmMap[r.payment_method] = (pmMap[r.payment_method] || 0) + Number(r.total_cents || 0); });
    const pmItems = Object.entries(pmMap).sort((a, b) => b[1] - a[1]);
    const pmTotal = pmItems.reduce((a, [, v]) => a + v, 0) || 1;
    $("pm-bars").innerHTML = pmItems.length
      ? pmItems
          .map(([pm, cents]) => {
            const pct = (cents / pmTotal) * 100;
            const dim = state.filterPms.size > 0 && !state.filterPms.has(pm) ? 'style="opacity:0.42"' : "";
            return `<div class="bar-item" data-toggle-pm="${escapeHtml(pm)}" ${dim}>
              <div class="bar-top"><span>${escapeHtml(pm)}</span><span><strong>${fmtBRL(cents)}</strong> <span class="muted">(${pct.toFixed(1).replace(".", ",")}%)</span></span></div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%;background:#60a5fa"></div></div>
            </div>`;
          })
          .join("")
      : `<p class="muted small">Sem gastos neste recorte.</p>`;

    $("pm-bars").querySelectorAll("[data-toggle-pm]").forEach((el) => {
      el.addEventListener("click", () => {
        const pm = el.getAttribute("data-toggle-pm");
        if (state.filterPms.has(pm)) state.filterPms.delete(pm);
        else state.filterPms.add(pm);
        renderResumo(true);
      });
    });
  }

  function renderMonthlyTable() {
    const isLivre = state.saldoMode === "livre";
    $("tbl-in-col").textContent = isLivre ? "Entradas" : "Renda";
    $("tbl-exp-col").textContent = isLivre ? "Consumo" : "Gastos";
    $("tbl-inv-col").textContent = isLivre ? "Aportes" : "Inv. líq.";
    $("tbl-saldo-col").textContent = isLivre ? "Livre" : "Operac.";
    const rows = [...getVisibleMonths()].reverse();
    $("monthly-table-body").innerHTML = rows
      .map((m) => {
        const cf = getMonthCashflow(m);
        const inC = isLivre ? cf.entFluxoC : cf.rendaC;
        const expC = isLivre ? cf.consFluxoC : cf.despC;
        const invC = isLivre ? cf.aporC : cf.invLiqC;
        const saldoC = isLivre ? cf.saldoLivC : cf.saldoOpC;
        const sel = m.month_key === state.selectedMonth ? "selected" : "";
        const inSub = isLivre && (cf.resgC > 0 || cf.vendasC > 0)
          ? `<span class="cell-sub">${[cf.resgC > 0 ? "c/ resg." : "", cf.vendasC > 0 ? "c/ venda" : ""].filter(Boolean).join(" • ")}</span>`
          : "";
        const expSub = isLivre && cf.bensCompraC > 0 ? `<span class="cell-sub">c/ bens</span>` : "";
        return `<tr class="${sel}" data-row-month="${escapeHtml(m.month_key)}">
          <td><strong>${escapeHtml(fmtMonth(m.month_key))}</strong></td>
          <td class="num">${fmtBRL(inC)}${inSub}</td>
          <td class="num">${fmtBRL(expC)}${expSub}</td>
          <td class="num">${fmtBRL(invC)}</td>
          <td class="num ${saldoC >= 0 ? "txt-pos" : "txt-neg"}">${fmtBRL(saldoC, true)}</td>
        </tr>`;
      })
      .join("");
    $("monthly-table-body").querySelectorAll("[data-row-month]").forEach((tr) => {
      tr.addEventListener("click", () => {
        state.selectedMonth = tr.getAttribute("data-row-month");
        $("month-select").value = state.selectedMonth;
        renderResumo();
      });
    });
  }

  // ---------------- Evolução Patrimonial ----------------
  function getEffectiveDepPct(asset) {
    if (asset.asset_type === "DIVIDA") return 0;
    return Number(asset.annual_depreciation_pct || 0);
  }

  function calcAssetValueAt(asset, refISO) {
    const acq = asset?.acquisition_date;
    if (!acq || refISO < acq) return 0;
    if (asset.asset_type === "INVESTIMENTO") return getInvestmentStats(asset, refISO).estC;
    const paid = Number(asset.purchase_value_cents || 0);
    const hasMarket = asset.current_value_cents != null && Number(asset.current_value_cents) > 0;
    if (asset.asset_type === "DIVIDA") return Math.round(hasMarket ? Number(asset.current_value_cents) : paid);

    const depPct = getEffectiveDepPct(asset);
    const rate = Math.max(-5, Math.min(0.95, depPct / 100));

    if (hasMarket) {
      const mktVal = Number(asset.current_value_cents);
      const valDate = asset.valuation_date && asset.valuation_date >= acq ? asset.valuation_date : acq;
      if (refISO < valDate) {
        const span = msOfISO(valDate) - msOfISO(acq);
        if (span <= 0) return Math.round(mktVal);
        const frac = (msOfISO(refISO) - msOfISO(acq)) / span;
        return Math.round(paid + (mktVal - paid) * frac);
      }
      const years = Math.max(0, (msOfISO(refISO) - msOfISO(valDate)) / (365.25 * 86400000));
      return Math.round(mktVal * Math.pow(1 - rate, years));
    }

    const years = Math.max(0, (msOfISO(refISO) - msOfISO(acq)) / (365.25 * 86400000));
    return Math.round(paid * Math.pow(1 - rate, years));
  }

  function calcAvgMonthlyContrib(monthsCount = 6) {
    const posMonths = state.monthly.filter((m) => Number(m.investido_cents || 0) > 0);
    const slice = posMonths.slice(-monthsCount);
    if (!slice.length) return 0;
    return Math.round(slice.reduce((a, m) => a + Number(m.investido_cents || 0), 0) / slice.length);
  }

  function getProjectedMonthlyContribCents() {
    if (state.patContribOverride !== "" && !Number.isNaN(parseDecimalBR(state.patContribOverride))) {
      return Math.max(0, Math.round(parseDecimalBR(state.patContribOverride) * 100));
    }
    return Math.max(0, calcAvgMonthlyContrib(6));
  }

  function getPatTotalsAt(refISO, invExtratoCumCents) {
    let bensC = 0;
    let bensPaidC = 0;
    let invManualC = 0;
    let divC = 0;

    state.assets.forEach((a) => {
      const val = calcAssetValueAt(a, refISO);
      if (a.asset_type === "DIVIDA") {
        divC += val;
      } else if (a.asset_type === "INVESTIMENTO") {
        invManualC += val;
      } else {
        bensC += val;
        if (refISO >= a.acquisition_date) bensPaidC += Number(a.purchase_value_cents || 0);
      }
    });

    const invC = state.patInvSource === "carteira" ? invManualC : invExtratoCumCents;
    return { invC, invManualC, bensC, bensPaidC, divC, netC: invC + bensC - divC };
  }

  function syncPatrimonioControls() {
    $("pat-inv-source-group").querySelectorAll(".seg-btn").forEach((b) =>
      b.classList.toggle("active", b.getAttribute("data-src") === state.patInvSource)
    );
    $("pat-horizon-group").querySelectorAll(".seg-btn").forEach((b) =>
      b.classList.toggle("active", b.getAttribute("data-horizon") === state.patHorizon)
    );
    if ($("pat-month-select") && state.selectedMonth) {
      $("pat-month-select").value = state.selectedMonth;
    }
  }

  function projectFuturePoint(monthsAhead, curTotals) {
    const rMonth = Math.pow(1 + Math.max(0, state.patYieldPct) / 100, 1 / 12) - 1;
    const contrib = getProjectedMonthlyContribCents();
    let inv = curTotals.invC;
    for (let i = 0; i < monthsAhead; i++) inv = inv * (1 + rMonth) + contrib;

    const yearsAhead = monthsAhead / 12;
    let bens = 0;
    let div = 0;
    state.assets.forEach((a) => {
      const curVal = calcAssetValueAt(a, todayISO());
      if (a.asset_type === "DIVIDA") {
        div += curVal;
      } else if (a.asset_type !== "INVESTIMENTO") {
        const rate = Math.max(-5, Math.min(0.95, getEffectiveDepPct(a) / 100));
        bens += Math.round(curVal * Math.pow(1 - rate, yearsAhead));
      }
    });

    const invC = Math.round(inv);
    return { invC, bensC: bens, divC: div, netC: invC + bens - div };
  }

  function renderPatrimonio() {
    $("pat-setup-banner").classList.toggle("hidden", state.assetsTableReady);
    $("pat-v7-banner").classList.toggle("hidden", !state.assetsTableReady || state.v7SchemaReady);
    syncPatrimonioControls();

    const selMonth = state.selectedMonth || todayISO().slice(0, 7);
    const refNow = state.monthly.some((m) => m.month_key === selMonth) ? lastDayOfMonthISO(selMonth) : todayISO();
    const mIdx = state.monthly.findIndex((m) => m.month_key === selMonth);
    const prevMonth = mIdx > 0 ? state.monthly[mIdx - 1] : null;
    const refPrev = prevMonth ? lastDayOfMonthISO(prevMonth.month_key) : null;

    const cumExtratoByMonth = {};
    let runInv = 0;
    state.monthly.forEach((m) => {
      runInv += Number(m.investido_cents || 0);
      cumExtratoByMonth[m.month_key] = runInv;
    });

    const totalExtratoInvC = cumExtratoByMonth[selMonth] ?? state.monthly.reduce((a, m) => a + Number(m.investido_cents || 0), 0);
    const prevExtratoInvC = prevMonth ? (cumExtratoByMonth[prevMonth.month_key] ?? 0) : 0;

    const cur = getPatTotalsAt(refNow, totalExtratoInvC);
    const prevTotals = refPrev ? getPatTotalsAt(refPrev, prevExtratoInvC) : null;
    const monthDeltaC = prevTotals ? cur.netC - prevTotals.netC : null;

    const deltaVsPaidC = cur.bensC - cur.bensPaidC;
    const invAssets = getInvAssets();
    const unlinkedCount = getUnlinkedInvTxs().length;

    $("pat-hero-label").textContent = `Patrimônio Líquido • ${fmtMonth(selMonth)}`;
    const heroEl = $("pat-hero-value");
    heroEl.textContent = fmtBRL(cur.netC);
    heroEl.className = `hero-value ${cur.netC >= 0 ? "pos" : "neg"}`;

    if (state.patInvSource === "carteira") {
      const diff = cur.invManualC - totalExtratoInvC;
      $("pat-hero-sub").textContent =
        !invAssets.length
          ? "Nenhum investimento cadastrado ainda (+ Adicionar → Investimento)"
          : `Carteira (${invAssets.length} ativo${invAssets.length > 1 ? "s" : ""}) • Extrato acum.: ${fmtBRL(totalExtratoInvC)} (${fmtBRL(diff, true)})${unlinkedCount > 0 ? ` • ${unlinkedCount} s/ vínculo` : ""}`;
    } else {
      $("pat-hero-sub").textContent =
        monthDeltaC != null
          ? `Variação vs ${fmtMonth(prevMonth.month_key)}: ${fmtBRL(monthDeltaC, true)}`
          : "Investimentos (extrato acum.) + Bens (estimados) − Dívidas";
    }

    const posInv = Math.max(0, cur.invC);
    const gross = posInv + cur.bensC;
    const badgeEl = $("pat-hero-badge");
    if (cur.divC > 0 && gross > 0) {
      badgeEl.textContent = `Dívida ${((cur.divC / gross) * 100).toFixed(1).replace(".", ",")}%`;
      badgeEl.className = "pill-badge warn";
    } else if (gross > 0) {
      badgeEl.textContent = `${((posInv / gross) * 100).toFixed(0)}% investido`;
      badgeEl.className = "pill-badge pos";
    } else {
      badgeEl.textContent = "Sem ativos";
      badgeEl.className = "pill-badge";
    }

    $("pat-kpi-inv-lbl").textContent = state.patInvSource === "carteira" ? "Invest. (carteira)" : "Invest. (extrato)";
    $("pat-kpi-inv").textContent = fmtBRL(cur.invC);
    $("pat-kpi-bens").textContent = fmtBRL(cur.bensC);
    $("pat-kpi-dep").textContent = fmtBRL(deltaVsPaidC, true);
    $("pat-kpi-div").textContent = fmtBRL(cur.divC);

    const compBar = $("pat-comp-bar");
    const compLegend = $("pat-comp-legend");
    let imoveisC = 0, veiculosOutrosC = 0;
    state.assets.forEach((a) => {
      const v = calcAssetValueAt(a, refNow);
      if (a.asset_type === "CASA" || a.asset_type === "APARTAMENTO") imoveisC += v;
      else if (a.asset_type !== "DIVIDA" && a.asset_type !== "INVESTIMENTO") veiculosOutrosC += v;
    });

    if (gross > 0) {
      const pInv = (posInv / gross) * 100;
      const pImo = (imoveisC / gross) * 100;
      const pVei = (veiculosOutrosC / gross) * 100;
      compBar.innerHTML = [
        pInv > 0 ? `<div class="comp-seg" style="width:${pInv.toFixed(1)}%;background:#818cf8"></div>` : "",
        pImo > 0 ? `<div class="comp-seg" style="width:${pImo.toFixed(1)}%;background:#60a5fa"></div>` : "",
        pVei > 0 ? `<div class="comp-seg" style="width:${pVei.toFixed(1)}%;background:#fbbf24"></div>` : "",
      ].join("");
      compLegend.innerHTML = `
        <span><i class="legend-dot" style="background:#818cf8"></i>Invest. ${pInv.toFixed(0)}%</span>
        ${imoveisC > 0 ? `<span><i class="legend-dot" style="background:#60a5fa"></i>Imóveis ${pImo.toFixed(0)}%</span>` : ""}
        ${veiculosOutrosC > 0 ? `<span><i class="legend-dot" style="background:#fbbf24"></i>Veíc./Bens ${pVei.toFixed(0)}%</span>` : ""}
      `;
    } else {
      compBar.innerHTML = "";
      compLegend.innerHTML = "";
    }

    renderPatrimonioChart(cur);
    renderPatProjTable(cur);
    renderInvPortfolioBar(refNow);
    renderAssetsList(refNow);
    renderInvestimentosSection(totalExtratoInvC);
  }

  function renderPatrimonioChart(curTotals) {
    const box = $("pat-chart");
    const legend = $("pat-chart-legend");
    let points = [];

    if (state.patHorizon === "hist") {
      $("pat-chart-title").textContent = "Evolução patrimonial (histórico)";
      $("pat-chart-sub").textContent =
        state.patInvSource === "carteira"
          ? "Carteira (base + aportes − resgates vinculados) + bens"
          : "Aportes acumulados do extrato + bens pela data de compra";
      let cumInv = 0;
      points = state.monthly.map((m) => {
        cumInv += Number(m.investido_cents || 0);
        const t = getPatTotalsAt(lastDayOfMonthISO(m.month_key), cumInv);
        return { label: fmtMonth(m.month_key).slice(0, 3), inv: t.invC, bens: t.bensC, div: t.divC, net: t.netC };
      });
    } else {
      const monthsAhead = Number(state.patHorizon);
      const baseYM = state.monthly.length ? state.monthly[state.monthly.length - 1].month_key : todayISO().slice(0, 7);
      const step = monthsAhead <= 12 ? 1 : monthsAhead <= 36 ? 3 : 6;
      $("pat-chart-title").textContent = `Projeção (+${monthsAhead / 12} ano${monthsAhead > 12 ? "s" : ""})`;
      $("pat-chart-sub").textContent = `Rend. ${String(state.patYieldPct).replace(".", ",")}% a.a. • Aporte ${fmtBRL(getProjectedMonthlyContribCents())}/mês`;
      for (let m = 0; m <= monthsAhead; m += step) {
        const p = projectFuturePoint(m, curTotals);
        points.push({
          label: m === 0 ? "Hoje" : monthsAhead <= 12 ? fmtMonth(addMonthsYM(baseYM, m)).slice(0, 3) : `+${m}m`,
          inv: p.invC, bens: p.bensC, div: p.divC, net: p.netC,
        });
      }
    }

    if (!points.length) {
      box.innerHTML = `<p class="muted small">Sem dados suficientes para exibir o gráfico.</p>`;
      legend.innerHTML = "";
      return;
    }

    const width = Math.max(340, points.length * 40);
    const height = 190;
    const padL = 36, padR = 8, padT = 16, padB = 26;
    const innerW = width - padL - padR;
    const innerH = height - padT - padB;
    const slotW = innerW / points.length;
    const maxPos = Math.max(100, ...points.map((p) => p.inv + p.bens));
    const maxNeg = Math.max(0, ...points.map((p) => p.div));
    const span = maxPos + maxNeg || 1;
    const zeroY = padT + (maxPos / span) * innerH;

    let svg = `
      <line x1="${padL}" y1="${padT}" x2="${width - padR}" y2="${padT}" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>
      <line x1="${padL}" y1="${zeroY}" x2="${width - padR}" y2="${zeroY}" stroke="rgba(148,163,184,0.38)" stroke-width="1"/>
      <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" font-size="9" fill="#94a3b8">${escapeHtml(fmtCompactBRL(maxPos))}</text>
      <text x="${padL - 4}" y="${zeroY + 3}" text-anchor="end" font-size="9" fill="#94a3b8">0</text>
    `;

    const netPts = [];
    points.forEach((p, i) => {
      const bw = Math.min(24, slotW * 0.6);
      const cx = padL + i * slotW + slotW / 2;
      const x = cx - bw / 2;
      const hInv = (p.inv / span) * innerH;
      const hBens = (p.bens / span) * innerH;
      const hDiv = (p.div / span) * innerH;
      if (hInv > 0) svg += `<rect x="${x}" y="${zeroY - hInv}" width="${bw}" height="${hInv}" rx="2" fill="#818cf8" opacity="0.88"/>`;
      if (hBens > 0) svg += `<rect x="${x}" y="${zeroY - hInv - hBens}" width="${bw}" height="${hBens}" rx="2" fill="#60a5fa" opacity="0.85"/>`;
      if (hDiv > 0) svg += `<rect x="${x}" y="${zeroY}" width="${bw}" height="${hDiv}" rx="2" fill="#f43f5e" opacity="0.72"/>`;
      netPts.push(`${cx.toFixed(1)},${(zeroY - (p.net / span) * innerH).toFixed(1)}`);
      if (points.length <= 15 || i % 2 === 0 || i === points.length - 1) {
        svg += `<text x="${cx}" y="${height - 8}" text-anchor="middle" font-size="9.5" fill="#94a3b8">${escapeHtml(p.label)}</text>`;
      }
    });
    if (maxNeg > 0 && netPts.length > 1) svg += `<polyline fill="none" stroke="#10b981" stroke-width="2" points="${netPts.join(" ")}"/>`;

    box.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">${svg}</svg>`;
    legend.innerHTML = `
      <span><i class="legend-dot" style="background:#818cf8"></i>Investimentos</span>
      <span><i class="legend-dot" style="background:#60a5fa"></i>Bens</span>
      ${maxNeg > 0 ? `<span><i class="legend-dot" style="background:#f43f5e"></i>Dívidas</span><span><i class="legend-dot" style="background:#10b981"></i>Líquido</span>` : ""}
    `;
  }

  function renderPatProjTable(curTotals) {
    const rows = [
      { label: "Hoje", ...curTotals },
      { label: "+1 ano", ...projectFuturePoint(12, curTotals) },
      { label: "+3 anos", ...projectFuturePoint(36, curTotals) },
      { label: "+5 anos", ...projectFuturePoint(60, curTotals) },
    ];
    $("pat-proj-table-body").innerHTML = rows
      .map(
        (r) => `<tr>
          <td><strong>${r.label}</strong></td>
          <td class="num">${fmtBRL(r.invC)}</td>
          <td class="num">${fmtBRL(r.bensC)}</td>
          <td class="num">${r.divC > 0 ? `-${fmtBRL(r.divC)}` : "—"}</td>
          <td class="num ${r.netC >= 0 ? "txt-pos" : "txt-neg"}">${fmtBRL(r.netC)}</td>
        </tr>`
      )
      .join("");
  }

  function openQuickInvTxModal(asset, direction = "OUT") {
    if (!asset) return;
    const isAporte = direction === "OUT";
    openModal(null, {
      kind: "INVESTMENT",
      direction,
      category_id: getInvCatId(),
      patrimonio_asset_id: asset.id,
      clean_merchant: `${isAporte ? "APORTE" : "RESGATE"} ${asset.name}`.toUpperCase().slice(0, 60),
      obs: isAporte ? `Aporte em ${asset.name}` : `Resgate de ${asset.name}`,
    });
  }

  function renderInvPortfolioBar(refNow) {
    const bar = $("inv-portfolio-bar");
    const pillsWrap = $("asset-filter-pills");
    pillsWrap.classList.toggle("hidden", !state.assetsTableReady || !state.assets.length);
    pillsWrap.querySelectorAll("[data-af]").forEach((b) =>
      b.classList.toggle("active", b.getAttribute("data-af") === state.patAssetFilter)
    );

    const invAssets = getInvAssets();
    if (!state.assetsTableReady || !invAssets.length) {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }

    let totalEstC = 0, totalBaseC = 0, totalAportesC = 0, totalResgatesC = 0, totalYieldC = 0;
    invAssets.forEach((a) => {
      const st = getInvestmentStats(a, refNow);
      totalEstC += st.estC;
      totalBaseC += st.baseValueC;
      totalAportesC += st.aportesPosBaseC;
      totalResgatesC += st.resgatesPosBaseC;
      totalYieldC += st.yieldEstC;
    });
    const unlinkedCount = getUnlinkedInvTxs().length;

    bar.classList.remove("hidden");
    bar.innerHTML = `
      <div class="inv-port-head">
        <div>
          <div class="inv-port-label">Carteira Total (${invAssets.length} invest.)</div>
          <div class="inv-port-total ${totalEstC < 0 ? "txt-neg" : ""}">${fmtBRL(totalEstC)}</div>
        </div>
        <button id="btn-port-new-inv" class="btn-mini ind" type="button">+ Novo invest.</button>
      </div>
      <div class="inv-port-meta">
        <span>Base: <strong>${fmtBRL(totalBaseC)}</strong></span>
        ${totalAportesC > 0 ? `<span class="txt-pos">+ Aportes: ${fmtBRL(totalAportesC)}</span>` : ""}
        ${totalResgatesC > 0 ? `<span class="txt-neg">− Resgates: ${fmtBRL(totalResgatesC)}</span>` : ""}
        ${totalYieldC !== 0 ? `<span class="txt-ind">Rend. est.: ${fmtBRL(totalYieldC, true)}</span>` : ""}
      </div>
      <div class="inv-port-actions">
        ${state.patInvSource !== "carteira" ? `<button id="btn-switch-carteira" class="btn-mini ind" type="button">Usar Carteira no PL</button>` : `<span class="pill-badge pos" style="font-size:10px;padding:3px 7px">Ativa no PL</span>`}
        ${unlinkedCount > 0 && state.v7SchemaReady ? `<button id="btn-scroll-unlinked" class="btn-mini out" type="button">${unlinkedCount} mov. sem vínculo ↓</button>` : ""}
      </div>
    `;

    $("btn-port-new-inv")?.addEventListener("click", () => openAssetModal(null, { asset_type: "INVESTIMENTO" }));
    $("btn-switch-carteira")?.addEventListener("click", () => {
      state.patInvSource = "carteira";
      localStorage.setItem("fi_pat_inv_src", "carteira");
      renderPatrimonio();
      showToast("Patrimônio agora usa a Carteira de investimentos!");
    });
    $("btn-scroll-unlinked")?.addEventListener("click", () => {
      $("inv-unlinked-wrap")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  function renderAssetsList(refNow) {
    const el = $("assets-list");
    if (!state.assetsTableReady) {
      el.innerHTML = `<p class="muted small">Crie a tabela <code>patrimonio_assets</code> no Supabase (SQL) para liberar o cadastro de bens.</p>`;
      return;
    }
    if (!state.assets.length) {
      el.innerHTML = `<p class="muted small">Nenhum bem, investimento ou dívida cadastrado ainda. Toque em <strong>+ Adicionar</strong> ou classifique uma compra na aba <strong>Revisão</strong>.</p>`;
      return;
    }

    const orderRank = (t) => (t === "INVESTIMENTO" ? 0 : t === "DIVIDA" ? 2 : 1);
    const filtered = state.assets
      .filter((a) => {
        if (state.patAssetFilter === "inv") return a.asset_type === "INVESTIMENTO";
        if (state.patAssetFilter === "div") return a.asset_type === "DIVIDA";
        if (state.patAssetFilter === "bens") return a.asset_type !== "INVESTIMENTO" && a.asset_type !== "DIVIDA";
        return true;
      })
      .sort((a, b) => {
        const ra = orderRank(a.asset_type), rb = orderRank(b.asset_type);
        if (ra !== rb) return ra - rb;
        return (a.name || "").localeCompare(b.name || "", "pt-BR");
      });

    if (!filtered.length) {
      el.innerHTML = `<p class="muted small">Nenhum item nesse filtro.</p>`;
      return;
    }

    el.innerHTML = filtered
      .map((a) => {
        const meta = ASSET_META[a.asset_type] || ASSET_META.OUTRO;
        if (a.asset_type === "INVESTIMENTO") {
          const st = getInvestmentStats(a, refNow);
          const effRate = getEffectiveDepPct(a);
          const modeLabel = st.mode === "ledger" ? "Razão" : "Foto";
          const rateStr = effRate < 0 ? `+${Math.abs(effRate).toFixed(1).replace(".", ",")}% a.a.` : effRate > 0 ? `−${effRate.toFixed(1).replace(".", ",")}% a.a.` : "0% (exato)";
          const movParts = [`Base (${fmtDateBR(st.baseDate)}): ${fmtBRL(st.baseValueC)}`];
          if (st.aportesPosBaseC > 0) movParts.push(`+${fmtBRL(st.aportesPosBaseC)}`);
          if (st.resgatesPosBaseC > 0) movParts.push(`−${fmtBRL(st.resgatesPosBaseC)}`);
          const deltaNet = st.aportesPosBaseC - st.resgatesPosBaseC + st.yieldEstC;
          const deltaStr = st.yieldEstC !== 0
            ? `Princ.: ${fmtBRL(st.principalC)}`
            : deltaNet === 0 ? "sem mov. pós-base" : `${fmtBRL(deltaNet, true)} pós-base`;
          const deltaCls = st.estC < 0 ? "txt-neg" : deltaNet > 0 ? "txt-pos" : deltaNet < 0 ? "txt-neg" : "txt-neutral";
          const footParts = [`${st.countTotal} mov. vinculada${st.countTotal === 1 ? "" : "s"}`];
          if (st.countBeforeBase > 0) footParts.push(`${st.countBeforeBase} hist.`);
          if (st.yieldEstC !== 0) footParts.push(`rend. ${fmtBRL(st.yieldEstC, true)}`);

          return `<div class="asset-card-wrap is-inv">
            <div class="asset-card" data-edit-asset="${escapeHtml(a.id)}">
              <div class="asset-left">
                <div class="asset-title-row">
                  <span class="asset-name">${escapeHtml(a.name)}</span>
                  <span class="asset-type-pill inv">${escapeHtml(modeLabel)}</span>
                </div>
                <div class="asset-meta">${escapeHtml(movParts.join(" • "))} &bull; ${escapeHtml(rateStr)}</div>
              </div>
              <div class="asset-right">
                <div class="asset-val ${st.estC < 0 ? "txt-neg" : ""}">${fmtBRL(st.estC)}</div>
                <div class="asset-delta ${deltaCls}">${escapeHtml(deltaStr)}</div>
              </div>
            </div>
            <div class="asset-card-footer">
              <span class="asset-foot-meta">${escapeHtml(footParts.join(" • "))}</span>
              <div class="inv-quick-actions">
                <button type="button" class="btn-mini in" data-inv-quick-in="${escapeHtml(a.id)}">+ Aporte</button>
                <button type="button" class="btn-mini out" data-inv-quick-out="${escapeHtml(a.id)}">− Resgate</button>
              </div>
            </div>
          </div>`;
        }

        const est = calcAssetValueAt(a, refNow);
        const paid = Number(a.purchase_value_cents || 0);
        const hasMkt = a.current_value_cents != null && Number(a.current_value_cents) > 0;
        const diff = est - paid;
        const effRate = getEffectiveDepPct(a);

        let rateLabel = "Estável (0%)";
        if (a.asset_type === "DIVIDA") rateLabel = "Passivo";
        else if (effRate > 0) rateLabel = `−${effRate.toFixed(1).replace(".", ",")}% a.a.${state.patRateMode === "base" && meta.depreciable ? " (base)" : ""}`;
        else if (effRate < 0) rateLabel = `+${Math.abs(effRate).toFixed(1).replace(".", ",")}% a.a.`;

        const mktTag = hasMkt && a.asset_type !== "DIVIDA" ? ` • FIPE: ${fmtBRL(a.current_value_cents)}` : "";
        const srcTag = a.source_tx_id ? " • Extrato" : "";
        const deltaCls = a.asset_type === "DIVIDA" ? "txt-neutral" : diff > 0 ? "txt-pos" : diff < 0 ? "txt-neg" : "txt-neutral";
        const deltaStr =
          a.asset_type === "DIVIDA"
            ? hasMkt ? `orig.: ${fmtBRL(paid)}` : "subtrai do PL"
            : diff === 0 ? "sem variação" : `${fmtBRL(diff, true)} vs pago`;

        return `<div class="asset-card" data-edit-asset="${escapeHtml(a.id)}">
          <div class="asset-left">
            <div class="asset-title-row">
              <span class="asset-name">${escapeHtml(a.name)}</span>
              <span class="asset-type-pill ${meta.pill}">${escapeHtml(meta.label)}</span>
            </div>
            <div class="asset-meta">${fmtDateBR(a.acquisition_date)} &bull; Pago: ${fmtBRL(paid)}${escapeHtml(mktTag)} &bull; ${escapeHtml(rateLabel)}${escapeHtml(srcTag)}</div>
          </div>
          <div class="asset-right">
            <div class="asset-val ${a.asset_type === "DIVIDA" ? "txt-neg" : ""}">${a.asset_type === "DIVIDA" ? "-" : ""}${fmtBRL(est)}</div>
            <div class="asset-delta ${deltaCls}">${escapeHtml(deltaStr)}</div>
          </div>
        </div>`;
      })
      .join("");

    el.querySelectorAll("[data-edit-asset]").forEach((row) => {
      row.addEventListener("click", () => {
        const asset = getAssetById(row.getAttribute("data-edit-asset"));
        if (asset) openAssetModal(asset);
      });
    });
    el.querySelectorAll("[data-inv-quick-in]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openQuickInvTxModal(getAssetById(btn.getAttribute("data-inv-quick-in")), "OUT");
      });
    });
    el.querySelectorAll("[data-inv-quick-out]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openQuickInvTxModal(getAssetById(btn.getAttribute("data-inv-quick-out")), "IN");
      });
    });
  }

  function renderInvestimentosSection(totalExtratoInvC) {
    const monthsN = state.monthly.length || 1;
    const totalInC = state.monthly.reduce((a, m) => a + Number(m.entradas_cents || 0), 0);
    $("inv-kpi-total").textContent = fmtBRL(totalExtratoInvC);
    $("inv-kpi-avg").textContent = fmtBRL(Math.round(totalExtratoInvC / monthsN));
    $("inv-kpi-rate").textContent = `${totalInC > 0 ? ((totalExtratoInvC / totalInC) * 100).toFixed(1).replace(".", ",") : "0,0"}%`;

    const box = $("inv-chart");
    const legend = $("inv-chart-legend");
    if (!state.monthly.length) {
      box.innerHTML = `<p class="muted small">Sem dados de investimento ainda.</p>`;
      legend.innerHTML = "";
    } else {
      let cum = 0;
      const rows = state.monthly.map((m) => {
        const v = Number(m.investido_cents || 0);
        cum += v;
        return { lbl: fmtMonth(m.month_key).slice(0, 3), v, cum };
      });
      const width = Math.max(340, rows.length * 40);
      const height = 190;
      const padL = 36, padR = 8, padT = 16, padB = 26;
      const innerW = width - padL - padR;
      const innerH = height - padT - padB;
      const slotW = innerW / rows.length;
      const maxBarPos = Math.max(100, ...rows.map((r) => Math.max(0, r.v)));
      const maxBarNeg = Math.max(0, ...rows.map((r) => Math.max(0, -r.v)));
      const maxCum = Math.max(100, ...rows.map((r) => Math.max(0, r.cum)));
      const negRatio = maxBarNeg > 0 ? Math.min(0.42, maxBarNeg / (maxBarPos + maxBarNeg)) : 0;
      const posH = innerH * (1 - negRatio);
      const negH = innerH * negRatio;
      const baseY = padT + posH;

      let svg = `
        <line x1="${padL}" y1="${baseY}" x2="${width - padR}" y2="${baseY}" stroke="rgba(148,163,184,0.35)" stroke-width="1"/>
        <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" font-size="9" fill="#10b981">${escapeHtml(fmtCompactBRL(maxCum))}</text>
      `;
      if (maxBarNeg > 0) {
        svg += `<text x="${padL - 4}" y="${padT + innerH}" text-anchor="end" font-size="8.5" fill="#f43f5e">-${escapeHtml(fmtCompactBRL(maxBarNeg))}</text>`;
      }
      const pts = [];
      rows.forEach((r, i) => {
        const cx = padL + i * slotW + slotW / 2;
        const bw = Math.min(20, slotW * 0.56);
        if (r.v > 0) {
          const bh = Math.max(2, (r.v / maxBarPos) * posH);
          svg += `<rect x="${cx - bw / 2}" y="${baseY - bh}" width="${bw}" height="${bh}" rx="3" fill="#818cf8" opacity="0.72"/>`;
        } else if (r.v < 0 && maxBarNeg > 0) {
          const bh = Math.max(2, (-r.v / maxBarNeg) * negH);
          svg += `<rect x="${cx - bw / 2}" y="${baseY}" width="${bw}" height="${bh}" rx="3" fill="#f43f5e" opacity="0.72"/>`;
        }
        const cumY = r.cum >= 0
          ? baseY - (r.cum / maxCum) * posH
          : baseY + Math.min(negH, maxBarNeg > 0 ? (-r.cum / maxBarNeg) * negH : 0);
        pts.push(`${cx.toFixed(1)},${cumY.toFixed(1)}`);
        svg += `<text x="${cx}" y="${height - 8}" text-anchor="middle" font-size="9.5" fill="#94a3b8">${escapeHtml(r.lbl)}</text>`;
      });
      if (pts.length > 1) svg += `<polyline fill="none" stroke="#10b981" stroke-width="2.2" points="${pts.join(" ")}"/>`;
      box.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet">${svg}</svg>`;
      legend.innerHTML = `<span><i class="legend-dot" style="background:#818cf8"></i>Aporte no mês</span>${maxBarNeg > 0 ? `<span><i class="legend-dot" style="background:#f43f5e"></i>Resgate líquido</span>` : ""}<span><i class="legend-dot" style="background:#10b981"></i>Acumulado</span>`;
    }

    renderUnlinkedInvQueue();

    const destMap = {};
    state.invTxs.forEach((tx) => {
      const key = (tx.clean_merchant || tx.raw_description || "INVESTIMENTO").trim();
      if (!destMap[key]) destMap[key] = { name: key, netCents: 0, count: 0 };
      destMap[key].netCents += -Number(tx.amount_cents || 0);
      destMap[key].count += 1;
    });
    const destItems = Object.values(destMap).filter((d) => d.netCents !== 0).sort((a, b) => b.netCents - a.netCents).slice(0, 8);
    const maxDest = Math.max(1, ...destItems.map((d) => Math.abs(d.netCents)));
    $("inv-destinations").innerHTML = destItems.length
      ? destItems
          .map(
            (d) => `<div class="bar-item" data-inv-search="${escapeHtml(d.name)}">
              <div class="bar-top"><span>${escapeHtml(d.name)} <span class="muted">(${d.count}x)</span></span><strong>${fmtBRL(d.netCents)}</strong></div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, (Math.abs(d.netCents) / maxDest) * 100).toFixed(1)}%;background:#818cf8"></div></div>
            </div>`
          )
          .join("")
      : `<p class="muted small">Nenhum lançamento do tipo Investimento encontrado.</p>`;

    $("inv-destinations").querySelectorAll("[data-inv-search]").forEach((el) => {
      el.addEventListener("click", () => {
        $("tx-month-filter").value = "";
        $("tx-kind-filter").value = "INVESTMENT";
        $("tx-cat-filter").value = "";
        $("tx-pm-filter").value = "";
        $("tx-search").value = el.getAttribute("data-inv-search");
        switchTab("extrato");
        loadTransactions(true);
      });
    });

    const recent = state.invTxs.slice(0, 12);
    $("inv-recent-list").innerHTML = recent.length
      ? recent
          .map((tx) => {
            const net = -Number(tx.amount_cents || 0);
            const linked = state.v7SchemaReady ? getAssetById(tx.patrimonio_asset_id) : null;
            const linkBadge = !state.v7SchemaReady
              ? ""
              : linked
                ? `<em class="tag-inv-linked">→ ${escapeHtml(linked.name)}</em>`
                : isTxAfterInvCutoff(tx.tx_date)
                  ? `<em class="tag-inv-unlinked">Sem vínculo</em>`
                  : `<em class="tag-inline">Histórico</em>`;
            return `<div class="tx-row" data-edit-inv="${escapeHtml(tx.id)}">
              <div class="tx-main">
                <div class="tx-merchant">${escapeHtml(tx.clean_merchant || tx.raw_description)}${linkBadge}</div>
                <div class="tx-meta">${fmtDateBR(tx.tx_date)} &bull; ${net >= 0 ? "Aporte" : "Resgate"} &bull; ${escapeHtml(tx.payment_method)}${tx.obs ? ` • ${escapeHtml(tx.obs)}` : ""}</div>
              </div>
              <div class="tx-val ${net >= 0 ? "txt-pos" : "txt-neg"}">${net >= 0 ? "+" : ""}${fmtBRL(net)}</div>
            </div>`;
          })
          .join("")
      : `<p class="muted small">Sem aportes recentes.</p>`;

    $("inv-recent-list").querySelectorAll("[data-edit-inv]").forEach((row) => {
      row.addEventListener("click", () => {
        const tx = state.invTxs.find((x) => x.id === row.getAttribute("data-edit-inv"));
        if (tx) openModal(tx);
      });
    });
  }

  function renderUnlinkedInvQueue() {
    const box = $("inv-unlinked-wrap");
    if (!state.assetsTableReady || !state.v7SchemaReady || !state.invTxs.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    const invAssets = getInvAssets();
    const cutoff = getInvCutoffDate();
    const activeUnlinked = getUnlinkedInvTxs();
    const histUnlinked = getHistoricalUnlinkedInvTxs();

    if (!invAssets.length) {
      box.classList.remove("hidden");
      box.style.borderColor = "rgba(129, 140, 248, 0.35)";
      box.innerHTML = `
        <div class="unlinked-head">
          <div>
            <strong class="small txt-ind">Cadastre seus investimentos primeiro</strong>
            <div class="muted" style="font-size:10.5px">Informe o valor total que você já tem investido. Os ${histUnlinked.length} lançamentos anteriores ficarão apenas no histórico, e só as próximas movimentações pedirão vínculo.</div>
          </div>
          <button id="btn-unlinked-create-inv" class="btn-mini ind" type="button">+ Criar invest.</button>
        </div>
      `;
      $("btn-unlinked-create-inv")?.addEventListener("click", () => openAssetModal(null, { asset_type: "INVESTIMENTO" }));
      return;
    }

    const unlinked = state.showHistoricalUnlinked ? [...activeUnlinked, ...histUnlinked] : activeUnlinked;

    if (!unlinked.length) {
      box.classList.remove("hidden");
      box.style.borderColor = "rgba(16, 185, 129, 0.35)";
      box.innerHTML = `
        <div class="unlinked-head">
          <div>
            <span class="small txt-pos">✓ Nenhum lançamento sem vínculo após ${fmtDateBR(cutoff)}.</span>
            ${histUnlinked.length > 0 ? `<div class="muted" style="font-size:10.5px">${histUnlinked.length} movimentações anteriores a ${fmtDateBR(cutoff)} já estão consideradas no saldo inicial.</div>` : ""}
          </div>
          ${histUnlinked.length > 0 ? `<button id="btn-toggle-hist-unlinked" class="link-btn" type="button">Ver anteriores</button>` : ""}
        </div>`;
      $("btn-toggle-hist-unlinked")?.addEventListener("click", () => {
        state.showHistoricalUnlinked = true;
        renderUnlinkedInvQueue();
      });
      return;
    }

    box.classList.remove("hidden");
    box.style.borderColor = "";
    const limit = state.showAllUnlinked ? unlinked.length : 12;
    const shown = unlinked.slice(0, limit);

    box.innerHTML = `
      <div class="unlinked-head">
        <div>
          <strong class="small txt-amber">Lançamentos sem vínculo (${activeUnlinked.length}${state.showHistoricalUnlinked ? ` + ${histUnlinked.length} hist.` : ""})</strong>
          <div class="muted" style="font-size:10.5px">${state.showHistoricalUnlinked ? "Exibindo também movimentações anteriores à data de corte" : `Movimentações após ${fmtDateBR(cutoff)} para atualizar a carteira`}</div>
        </div>
        ${histUnlinked.length > 0 ? `<button id="btn-toggle-hist-unlinked" class="link-btn" type="button">${state.showHistoricalUnlinked ? "Ocultar hist." : `Ver hist. (${histUnlinked.length})`}</button>` : ""}
      </div>
      ${
        !invAssets.length
          ? `<p class="muted small" style="margin:0">Crie pelo menos um ativo do tipo <strong>Investimento</strong> para vincular esses lançamentos.</p>`
          : shown
              .map((tx) => {
                const net = -Number(tx.amount_cents || 0);
                const isAporte = net >= 0;
                const suggestedId = findRuleDefaultInvAssetId(tx);
                return `<div class="unlinked-row">
                  <div class="unlinked-top">
                    <div class="tx-main">
                      <div class="tx-merchant" style="font-size:12px">${escapeHtml(tx.clean_merchant || tx.raw_description)}</div>
                      <div class="tx-meta">${fmtDateBR(tx.tx_date)} &bull; ${isAporte ? "Aporte" : "Resgate"} &bull; ${escapeHtml(tx.payment_method)}</div>
                    </div>
                    <strong class="tx-val ${isAporte ? "txt-pos" : "txt-neg"}" style="font-size:12px">${isAporte ? "+" : ""}${fmtBRL(net)}</strong>
                  </div>
                  <div class="unlinked-controls">
                    <select data-link-select="${escapeHtml(tx.id)}">
                      <option value="">Escolher investimento...</option>
                      ${invAssets.map((a) => `<option value="${escapeHtml(a.id)}" ${suggestedId === a.id ? "selected" : ""}>${escapeHtml(a.name)}</option>`).join("")}
                    </select>
                    <button type="button" class="btn-mini ind" data-link-save="${escapeHtml(tx.id)}">Vincular</button>
                  </div>
                </div>`;
              })
              .join("")
      }
      ${
        invAssets.length && unlinked.length > 12
          ? `<button id="btn-toggle-all-unlinked" class="link-btn" type="button">${state.showAllUnlinked ? "Mostrar menos" : `Ver todos (${unlinked.length})`}</button>`
          : ""
      }
    `;

    $("btn-unlinked-create-inv")?.addEventListener("click", () => openAssetModal(null, { asset_type: "INVESTIMENTO" }));
    $("btn-toggle-hist-unlinked")?.addEventListener("click", () => {
      state.showHistoricalUnlinked = !state.showHistoricalUnlinked;
      renderUnlinkedInvQueue();
    });
    $("btn-toggle-all-unlinked")?.addEventListener("click", () => {
      state.showAllUnlinked = !state.showAllUnlinked;
      renderUnlinkedInvQueue();
    });

    box.querySelectorAll("[data-link-save]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const txId = btn.getAttribute("data-link-save");
        const sel = box.querySelector(`[data-link-select="${txId}"]`);
        const assetId = sel?.value || "";
        if (!assetId) {
          showToast("Escolha um investimento na lista.");
          return;
        }
        const tx = state.invTxs.find((x) => x.id === txId);
        const asset = getAssetById(assetId);
        btn.disabled = true;
        const { error } = await sb
          .from("transactions")
          .update({ patrimonio_asset_id: assetId, updated_at: new Date().toISOString() })
          .eq("id", txId);
        if (error) {
          btn.disabled = false;
          showToast(`Erro ao vincular: ${error.message}`);
          return;
        }
        const base = asset ? getInvBase(asset) : null;
        const counted = asset && tx && txCountsForInvBase(tx.tx_date, base.mode, base.baseDate);
        showToast(
          counted
            ? `Vinculado a ${asset.name} (saldo atualizado!)`
            : `Vinculado ao histórico de ${asset?.name || "investimento"} (data ≤ base do snapshot).`
        );
        await loadDashboardData();
      });
    });
  }

  // ---------------- Revisão & Regras (com cadastro inline de Patrimônio!) ----------------
  function renderRevisao() {
    const list = $("review-list");
    if (!state.pending.length) {
      list.innerHTML = `<p class="muted small">Tudo revisado! Nenhum lançamento pendente no banco.</p>`;
    } else {
      const catOpts = state.categories
        .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.display_name)}</option>`)
        .join("");
      const invAssets = getInvAssets();

      list.innerHTML = state.pending
        .map((tx) => {
          const defaultPattern = (tx.clean_merchant || tx.canonical_key || "").slice(0, 28);
          const absValStr = (Math.abs(Number(tx.amount_cents || 0)) / 100).toFixed(2);
          const isOut = Number(tx.amount_cents || 0) < 0;
          const isAsset = tx.kind === "ASSET";
          const isInv = tx.kind === "INVESTMENT";
          const preInvId = tx.patrimonio_asset_id || findRuleDefaultInvAssetId(tx) || "";
          const invOpts = invAssets
            .map((a) => `<option value="${escapeHtml(a.id)}" ${preInvId === a.id ? "selected" : ""}>${escapeHtml(a.name)}</option>`)
            .join("");
          return `<form class="review-item" data-review-id="${escapeHtml(tx.id)}">
            <div class="review-head">
              <div>
                <strong>${escapeHtml(tx.clean_merchant || tx.raw_description)}</strong>
                <div class="muted small">${fmtDateBR(tx.tx_date)} &bull; ${escapeHtml(tx.operation_type)} &bull; ${escapeHtml(tx.payment_method)}</div>
              </div>
              <strong class="tx-val">${fmtBRL(tx.amount_cents)}</strong>
            </div>
            <div class="grid-2">
              <label class="field">
                <span>Tipo</span>
                <select name="kind">
                  <option value="EXPENSE" ${tx.kind === "EXPENSE" ? "selected" : ""}>Consumo</option>
                  <option value="INCOME" ${tx.kind === "INCOME" ? "selected" : ""}>Entrada</option>
                  <option value="INVESTMENT" ${tx.kind === "INVESTMENT" ? "selected" : ""}>Investimento</option>
                  <option value="ASSET" ${isAsset ? "selected" : ""}>Patrimônio (Bem)</option>
                  <option value="CARD_PAYMENT" ${tx.kind === "CARD_PAYMENT" ? "selected" : ""}>Fatura cartão</option>
                  <option value="TRANSFER" ${tx.kind === "TRANSFER" ? "selected" : ""}>Transf. interna</option>
                </select>
              </label>
              <label class="field">
                <span>Categoria</span>
                <select name="category_id" required>
                  <option value="">Escolher...</option>
                  ${catOpts}
                </select>
              </label>
            </div>

            <!-- Bloco inline exibido ao classificar como Patrimônio (Bem) -->
            <div class="asset-inline-box ${isAsset ? "" : "hidden"}" data-asset-box>
              <div class="asset-inline-head">
                <span>◆ Cadastro do bem (fora do consumo)</span>
              </div>
              <label class="checkbox-row small">
                <input name="add_to_patrimonio" type="checkbox" ${isOut ? "checked" : ""} />
                Registrar automaticamente na aba Patrim.
              </label>
              <div class="stack-sm" data-asset-fields>
                <div class="grid-2">
                  <label class="field">
                    <span>Nome do bem</span>
                    <input name="asset_name" type="text" placeholder="Ex.: Honda CG 160, Gol..." value="" />
                  </label>
                  <label class="field">
                    <span>O que é o bem</span>
                    <select name="asset_type">
                      <option value="MOTO">Moto</option>
                      <option value="CARRO">Carro</option>
                      <option value="CASA">Casa</option>
                      <option value="APARTAMENTO">Apartamento</option>
                      <option value="EQUIPAMENTO">Equipamento</option>
                      <option value="INVESTIMENTO">Investimento (Carteira)</option>
                      <option value="OUTRO">Outro bem</option>
                    </select>
                  </label>
                </div>
                <div class="grid-2">
                  <label class="field">
                    <span>Valor pago (R$)</span>
                    <input name="asset_paid" type="number" step="0.01" min="0.01" value="${absValStr}" />
                  </label>
                  <label class="field">
                    <span>Quanto vale hoje (R$)</span>
                    <input name="asset_market" type="number" step="0.01" min="0" placeholder="FIPE (opcional)" />
                  </label>
                </div>
                <div class="grid-2">
                  <label class="field">
                    <span>Variação no tempo</span>
                    <select name="asset_rate_mode">
                      <option value="dep" selected>Desvaloriza (% a.a.)</option>
                      <option value="app">Valoriza (% a.a.)</option>
                      <option value="fix">Estável (0%)</option>
                    </select>
                  </label>
                  <label class="field">
                    <span>Taxa (% ao ano)</span>
                    <input name="asset_rate_val" type="number" step="0.01" min="0" max="95" value="6" />
                  </label>
                </div>
                <div class="preview-pill" data-asset-preview></div>
              </div>
            </div>

            <!-- Bloco inline exibido ao classificar como Investimento -->
            <div class="inv-inline-box ${isInv && state.v7SchemaReady ? "" : "hidden"}" data-inv-box>
              <div class="inv-inline-head">
                <span>◆ Filiado à carteira (${isOut ? "Aporte +" : "Resgate −"})</span>
              </div>
              <label class="field">
                <span>Qual investimento?</span>
                <select name="inv_asset_id">
                  <option value="">Não vincular agora</option>
                  ${invOpts}
                  <option value="__NEW__">+ Criar novo investimento...</option>
                </select>
              </label>
              <div class="stack-sm hidden" data-inv-new-fields>
                <div class="grid-2">
                  <label class="field">
                    <span>Nome do investimento</span>
                    <input name="new_inv_name" type="text" placeholder="Ex.: Aposentadoria IPCA+ 2040" />
                  </label>
                  <label class="field">
                    <span>Modo de cálculo</span>
                    <select name="new_inv_mode">
                      <option value="ledger" selected>Razão (soma todos)</option>
                      <option value="snapshot">Foto (saldo real + novos)</option>
                    </select>
                  </label>
                </div>
                <label class="field">
                  <span>Saldo inicial / antes deste mov. (R$)</span>
                  <input name="new_inv_base" type="number" step="0.01" min="0" value="0.00" />
                </label>
              </div>
              <div class="preview-pill inv" data-inv-preview></div>
            </div>

            <label class="field">
              <span>Observação (OBS)</span>
              <input name="obs" type="text" value="${escapeHtml(tx.obs || "")}" placeholder="Opcional (ex.: compra moto, entre contas...)" />
            </label>
            <label class="checkbox-row small">
              <input name="create_rule" type="checkbox" ${isAsset ? "" : "checked"} />
              Criar regra automática para os próximos extratos
            </label>
            <input name="pattern" type="text" class="text-input" value="${escapeHtml(defaultPattern)}" placeholder="Padrão de busca (ex.: PADARIA)" />
            <button type="submit" class="btn-primary sm">Salvar &amp; Aprovar</button>
          </form>`;
        })
        .join("");

      const transferCatId = getTransferCatId();
      const assetCatId = getAssetCatId();
      const invCatId = getInvCatId();

      list.querySelectorAll("form[data-review-id]").forEach((form) => {
        const txRef = state.pending.find((x) => x.id === form.getAttribute("data-review-id"));
        const kindSel = form.querySelector('[name="kind"]');
        const catSel = form.querySelector('[name="category_id"]');
        const ruleChk = form.querySelector('[name="create_rule"]');
        const assetBox = form.querySelector("[data-asset-box]");
        const assetFields = form.querySelector("[data-asset-fields]");
        const addAssetChk = form.querySelector('[name="add_to_patrimonio"]');
        const aTypeSel = form.querySelector('[name="asset_type"]');
        const aPaidInp = form.querySelector('[name="asset_paid"]');
        const aMktInp = form.querySelector('[name="asset_market"]');
        const aModeSel = form.querySelector('[name="asset_rate_mode"]');
        const aRateInp = form.querySelector('[name="asset_rate_val"]');
        const aPrevEl = form.querySelector("[data-asset-preview]");
        const invBox = form.querySelector("[data-inv-box]");
        const invAssetSel = form.querySelector('[name="inv_asset_id"]');
        const invNewFields = form.querySelector("[data-inv-new-fields]");
        const invNewMode = form.querySelector('[name="new_inv_mode"]');
        const invNewBase = form.querySelector('[name="new_inv_base"]');
        const invPrevEl = form.querySelector("[data-inv-preview]");

        const updateInlinePreview = () => {
          const paidC = Math.round((parseDecimalBR(aPaidInp.value) || 0) * 100);
          const mktRaw = aMktInp.value.trim();
          const mktC = mktRaw ? Math.round((parseDecimalBR(mktRaw) || 0) * 100) : 0;
          const baseC = mktC > 0 ? mktC : paidC;
          aRateInp.disabled = aModeSel.value === "fix";
          if (aModeSel.value === "fix") aRateInp.value = "0";
          const rate = depFromMode(aModeSel.value, aRateInp.value) / 100;
          if (baseC <= 0) {
            aPrevEl.textContent = "Informe o valor pago ou valor de mercado para simular.";
            return;
          }
          const y1 = Math.round(baseC * Math.pow(1 - rate, 1));
          const y3 = Math.round(baseC * Math.pow(1 - rate, 3));
          const diffPaid = mktC > 0 && paidC > 0 ? ` (${fmtBRL(mktC - paidC, true)} vs pago)` : "";
          aPrevEl.textContent = `Base hoje: ${fmtBRL(baseC)}${diffPaid} • +1A: ${fmtBRL(y1)} • +3A: ${fmtBRL(y3)}`;
        };

        const updateInlineInvPreview = () => {
          if (!invPrevEl || !txRef) return;
          const val = invAssetSel.value;
          const isNew = val === "__NEW__";
          invNewFields.classList.toggle("hidden", !isNew);
          const deltaC = -Number(txRef.amount_cents || 0);
          invPrevEl.className = "preview-pill inv";
          if (!val) {
            invPrevEl.textContent = "Ficará como 'Sem vínculo' na aba Patrim. até você filiar.";
            return;
          }
          if (isNew) {
            const baseC = Math.round((parseDecimalBR(invNewBase.value) || 0) * 100);
            const after = invNewMode.value === "ledger" ? baseC + deltaC : baseC;
            invPrevEl.textContent = invNewMode.value === "ledger"
              ? `Novo ativo (Razão): ${fmtBRL(baseC)} → ${fmtBRL(after)} (${fmtBRL(deltaC, true)})`
              : `Novo ativo (Foto): saldo base ${fmtBRL(baseC)} (este mov. fica no histórico).`;
            return;
          }
          const asset = getAssetById(val);
          if (!asset) return;
          const st = getInvestmentStats(asset, todayISO());
          const counts = txCountsForInvBase(txRef.tx_date, st.mode, st.baseDate);
          if (!counts) {
            invPrevEl.className = "preview-pill warn";
            invPrevEl.textContent = `Data ${fmtDateBR(txRef.tx_date)} ≤ base do snapshot (${fmtDateBR(st.baseDate)}): fica no histórico sem somar em dobro.`;
            return;
          }
          invPrevEl.textContent = `${asset.name}: ${fmtBRL(st.estC)} → ${fmtBRL(st.estC + deltaC)} (${fmtBRL(deltaC, true)})`;
        };

        const syncReviewAssetUI = (switchedToAsset = false, switchedToInv = false) => {
          const isAssetNow = kindSel.value === "ASSET" || (assetCatId && catSel.value === assetCatId);
          const isInvNow = kindSel.value === "INVESTMENT";
          assetBox.classList.toggle("hidden", !isAssetNow);
          assetFields.classList.toggle("hidden", !addAssetChk.checked);
          invBox.classList.toggle("hidden", !(isInvNow && state.v7SchemaReady));
          if (switchedToAsset) {
            ruleChk.checked = false;
            if (assetCatId) catSel.value = assetCatId;
          }
          if (switchedToInv && invCatId && !catSel.value) catSel.value = invCatId;
          if (isAssetNow) updateInlinePreview();
          if (isInvNow && state.v7SchemaReady) updateInlineInvPreview();
        };

        kindSel.addEventListener("change", () => {
          if (kindSel.value === "TRANSFER" && transferCatId && !catSel.value) catSel.value = transferCatId;
          syncReviewAssetUI(kindSel.value === "ASSET", kindSel.value === "INVESTMENT");
        });

        catSel.addEventListener("change", () => {
          if (transferCatId && catSel.value === transferCatId) {
            kindSel.value = "TRANSFER";
            syncReviewAssetUI(false, false);
          } else if (assetCatId && catSel.value === assetCatId) {
            kindSel.value = "ASSET";
            syncReviewAssetUI(true, false);
          } else if (invCatId && catSel.value === invCatId) {
            kindSel.value = "INVESTMENT";
            syncReviewAssetUI(false, true);
          }
        });

        addAssetChk.addEventListener("change", () => syncReviewAssetUI(false, false));
        aTypeSel.addEventListener("change", () => {
          const meta = ASSET_META[aTypeSel.value] || ASSET_META.OUTRO;
          aModeSel.value = meta.defaultMode;
          aRateInp.value = String(meta.defaultRate);
          updateInlinePreview();
        });
        [aPaidInp, aMktInp, aModeSel, aRateInp].forEach((inp) => inp.addEventListener("input", updateInlinePreview));
        aModeSel.addEventListener("change", updateInlinePreview);
        [invAssetSel, invNewMode].forEach((el) => el?.addEventListener("change", updateInlineInvPreview));
        invNewBase?.addEventListener("input", updateInlineInvPreview);
        syncReviewAssetUI(false, false);

        form.addEventListener("submit", async (e) => {
          e.preventDefault();
          const txId = form.getAttribute("data-review-id");
          const tx = state.pending.find((x) => x.id === txId);
          const fd = new FormData(form);
          let kind = String(fd.get("kind"));
          const catId = String(fd.get("category_id"));
          const obs = String(fd.get("obs") || "").trim() || null;
          const createRule = ruleChk.checked;
          const pattern = String(fd.get("pattern") || "").trim().toUpperCase();

          if (!catId) {
            showToast("Escolha uma categoria.");
            return;
          }
          if (transferCatId && catId === transferCatId) kind = "TRANSFER";
          if (assetCatId && catId === assetCatId) kind = "ASSET";

          const shouldAddAsset = kind === "ASSET" && addAssetChk.checked;
          let assetPayload = null;
          let linkedInvAssetId = null;
          let newInvPayload = null;

          if (kind === "INVESTMENT" && state.v7SchemaReady && invAssetSel) {
            const picked = invAssetSel.value;
            if (picked === "__NEW__") {
              const niName = String(fd.get("new_inv_name") || "").trim();
              const niMode = String(fd.get("new_inv_mode") || "ledger");
              const niBaseC = Math.max(0, Math.round((parseDecimalBR(fd.get("new_inv_base")) || 0) * 100));
              if (!niName) {
                showToast("Informe o nome do novo investimento.");
                return;
              }
              newInvPayload = {
                user_id: state.session.user.id,
                name: niName,
                asset_type: "INVESTIMENTO",
                calc_mode: niMode,
                purchase_value_cents: niBaseC,
                current_value_cents: niMode === "snapshot" ? niBaseC : null,
                valuation_date: niMode === "snapshot" ? todayISO() : null,
                acquisition_date: tx.tx_date,
                annual_depreciation_pct: 0,
                notes: `Criado na revisão (${fmtDateBR(tx.tx_date)})`,
                is_active: true,
                updated_at: new Date().toISOString(),
              };
            } else if (picked) {
              linkedInvAssetId = picked;
            }
          }

          if (shouldAddAsset) {
            if (!state.assetsTableReady) {
              showToast("Rode primeiro o SQL de patrimônio no Supabase.");
              return;
            }
            const aName = String(fd.get("asset_name") || "").trim();
            const aType = String(fd.get("asset_type") || "OUTRO");
            const aPaidC = Math.round((parseDecimalBR(fd.get("asset_paid")) || 0) * 100);
            const aMktRaw = String(fd.get("asset_market") || "").trim();
            const aMktC = aMktRaw ? Math.round((parseDecimalBR(aMktRaw) || 0) * 100) : null;
            if (aMktC != null && aMktC < 0) {
              showToast("O valor de mercado não pode ser negativo.");
              return;
            }
            if (!aName || aPaidC <= 0) {
              showToast("Preencha o nome do bem e o valor pago (> 0).");
              return;
            }
            const depPct = depFromMode(String(fd.get("asset_rate_mode") || "dep"), fd.get("asset_rate_val"));
            assetPayload = {
              user_id: state.session.user.id,
              name: aName,
              asset_type: aType,
              purchase_value_cents: aPaidC,
              current_value_cents: aMktC && aMktC > 0 ? aMktC : null,
              valuation_date: aMktC && aMktC > 0 ? todayISO() : null,
              acquisition_date: tx.tx_date,
              annual_depreciation_pct: depPct,
              notes: obs || `Origem: extrato ${fmtDateBR(tx.tx_date)}`,
              source_tx_id: tx.id,
              is_active: true,
              updated_at: new Date().toISOString(),
            };
          }

          const btn = form.querySelector('button[type="submit"]');
          btn.disabled = true;
          try {
            if (newInvPayload) {
              const { data: createdInv, error: niErr } = await sb
                .from("patrimonio_assets")
                .insert(newInvPayload)
                .select("id")
                .single();
              if (niErr) throw niErr;
              linkedInvAssetId = createdInv.id;
            }

            const txUpdate = {
              kind,
              category_id: catId,
              obs,
              needs_review: false,
              updated_at: new Date().toISOString(),
            };
            if (state.v7SchemaReady) {
              txUpdate.patrimonio_asset_id = kind === "INVESTMENT" ? linkedInvAssetId : null;
            }

            const { error: upErr } = await sb.from("transactions").update(txUpdate).eq("id", txId);
            if (upErr) throw upErr;

            if (assetPayload) {
              const existingAsset = state.assets.find((a) => a.source_tx_id === tx.id);
              const { error: aErr } = existingAsset
                ? await sb.from("patrimonio_assets").update(assetPayload).eq("id", existingAsset.id)
                : await sb.from("patrimonio_assets").insert(assetPayload);
              if (aErr) throw aErr;
            }

            if (createRule && pattern) {
              if (!state.rules.some((r) => (r.pattern || "").toUpperCase() === pattern)) {
                const rulePayload = {
                  user_id: state.session.user.id,
                  pattern,
                  match_type: "CONTAINS",
                  priority: kind === "TRANSFER" ? 15 : 45,
                  kind,
                  category_id: catId,
                  payment_method: tx?.payment_method || null,
                  default_obs: obs,
                  auto_confirm: true,
                  active: true,
                };
                if (state.v7SchemaReady && kind === "INVESTMENT" && linkedInvAssetId) {
                  rulePayload.default_asset_id = linkedInvAssetId;
                }
                const { error: rErr } = await sb.from("categorization_rules").insert(rulePayload);
                if (rErr) throw rErr;
              }
            }

            showToast(
              assetPayload
                ? "Classificado como Patrimônio e bem cadastrado!"
                : newInvPayload
                  ? "Investimento criado e lançamento vinculado!"
                  : linkedInvAssetId
                    ? "Aprovado e vinculado à carteira!"
                    : "Aprovado e sincronizado!"
            );
            await loadDashboardData();
          } catch (err) {
            console.error(err);
            showToast(`Erro ao salvar: ${err.message}`);
            btn.disabled = false;
          }
        });
      });
    }

    renderRules();
  }

  function renderRules() {
    const box = $("rules-list");
    box.classList.toggle("hidden", !state.showRules);
    $("btn-toggle-rules").textContent = state.showRules ? "Ocultar" : `Mostrar (${state.rules.length})`;
    if (!state.showRules) return;

    box.innerHTML = state.rules
      .map((r) => {
        const cat = state.catById[r.category_id];
        const rAsset = r.default_asset_id ? getAssetById(r.default_asset_id) : null;
        const rAssetTag = rAsset ? ` • → ${rAsset.name}` : "";
        return `<div class="rule-row">
          <div>
            <strong>${escapeHtml(r.pattern)}</strong>
            <div class="muted small">${escapeHtml(r.kind)} &bull; ${escapeHtml(cat?.display_name || "—")} &bull; P${r.priority}${escapeHtml(rAssetTag)}</div>
          </div>
          <button type="button" class="chip ${r.active ? "active" : ""}" data-toggle-rule="${escapeHtml(r.id)}" data-active="${r.active}">
            ${r.active ? "Ativa" : "Off"}
          </button>
        </div>`;
      })
      .join("");

    box.querySelectorAll("[data-toggle-rule]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-toggle-rule");
        const nextActive = btn.getAttribute("data-active") !== "true";
        const { error } = await sb.from("categorization_rules").update({ active: nextActive }).eq("id", id);
        if (error) { showToast(`Erro: ${error.message}`); return; }
        await loadDashboardData();
      });
    });
  }

  // ---------------- Extrato ----------------
  async function loadTransactions(reset = true) {
    if (reset) {
      state.txOffset = 0;
      state.txRows = [];
    }

    const ym = $("tx-month-filter").value;
    const kind = $("tx-kind-filter").value;
    const catId = $("tx-cat-filter").value;
    const pm = $("tx-pm-filter").value;
    const search = $("tx-search").value.trim();
    const showDups = $("tx-show-dups").checked;

    let q = sb
      .from("transactions")
      .select("*", { count: "exact" })
      .order("tx_date", { ascending: false })
      .order("created_at", { ascending: false });

    if (!showDups) q = q.eq("duplicate_status", "UNIQUE");
    if (ym) {
      const [y, m] = ym.split("-").map(Number);
      q = q.gte("tx_date", `${ym}-01`).lte("tx_date", `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`);
    }
    if (kind) q = q.eq("kind", kind);
    if (catId) q = q.eq("category_id", catId);
    if (pm) q = q.eq("payment_method", pm);
    if (search) {
      const safe = search.replace(/[%_,()]/g, "");
      q = q.or(`clean_merchant.ilike.%${safe}%,raw_description.ilike.%${safe}%,obs.ilike.%${safe}%`);
    }

    const { data, count, error } = await q.range(state.txOffset, state.txOffset + PAGE_SIZE - 1);
    if (error) { showToast(`Erro no extrato: ${error.message}`); return; }

    state.txRows = reset ? data || [] : state.txRows.concat(data || []);
    state.txOffset += (data || []).length;
    state.txHasMore = state.txOffset < (count || 0);

    $("tx-list-title").textContent = `Lançamentos (${count ?? 0})`;
    $("tx-list-sum").textContent = `Exibidos: ${fmtBRL(state.txRows.reduce((a, r) => a + Number(r.amount_cents || 0), 0), true)}`;

    const el = $("tx-list");
    if (!state.txRows.length) {
      el.innerHTML = `<p class="muted small">Nenhum lançamento encontrado com esses filtros.</p>`;
    } else {
      el.innerHTML = state.txRows
        .map((tx) => {
          const cat = state.catById[tx.category_id];
          const dupTag = tx.duplicate_status !== "UNIQUE" ? ` • [${tx.duplicate_status}]` : "";
          const obsTag = tx.obs ? ` • ${tx.obs}` : "";
          const linkedInv = tx.kind === "INVESTMENT" && state.v7SchemaReady ? getAssetById(tx.patrimonio_asset_id) : null;
          const kindTag = tx.kind === "TRANSFER"
            ? " • [Transf.]"
            : tx.kind === "ASSET"
              ? " • [Bem]"
              : tx.kind === "INVESTMENT"
                ? Number(tx.amount_cents) >= 0 ? " • [Resgate]" : " • [Aporte]"
                : "";
          const invPill = tx.kind === "INVESTMENT" && state.v7SchemaReady
            ? linkedInv
              ? `<em class="tag-inv-linked">→ ${escapeHtml(linkedInv.name)}</em>`
              : isTxAfterInvCutoff(tx.tx_date)
                ? `<em class="tag-inv-unlinked">Sem vínculo</em>`
                : `<em class="tag-inline">Histórico</em>`
            : "";
          const valCls = tx.kind === "TRANSFER" ? "txt-neutral" : tx.kind === "ASSET" ? "txt-blue" : Number(tx.amount_cents) >= 0 ? "txt-pos" : "";
          return `<div class="tx-row" data-edit-tx="${escapeHtml(tx.id)}">
            <div class="tx-main">
              <div class="tx-merchant">${escapeHtml(tx.clean_merchant || tx.raw_description)}${invPill}</div>
              <div class="tx-meta">${fmtDateBR(tx.tx_date)} &bull; ${escapeHtml(cat?.display_name || "Pendente")} &bull; ${escapeHtml(tx.payment_method)}${escapeHtml(kindTag)}${escapeHtml(obsTag)}${escapeHtml(dupTag)}</div>
            </div>
            <div class="tx-val ${valCls}">${fmtBRL(tx.amount_cents, true)}</div>
          </div>`;
        })
        .join("");

      el.querySelectorAll("[data-edit-tx]").forEach((row) => {
        row.addEventListener("click", () => {
          const tx = state.txRows.find((r) => r.id === row.getAttribute("data-edit-tx"));
          if (tx) openModal(tx);
        });
      });
    }

    $("btn-tx-more").classList.toggle("hidden", !state.txHasMore);
  }

  // ---------------- Importar ----------------
  function renderBatches() {
    $("batch-count").textContent = `${state.batches.length} lote(s)`;
    const el = $("batches-list");
    if (!state.batches.length) {
      el.innerHTML = `<p class="muted small">Nenhum lote importado.</p>`;
      return;
    }
    el.innerHTML = state.batches
      .map((b) => {
        const cls = b.status === "COMPLETED" ? "pos" : b.status === "FAILED" ? "neg" : "warn";
        return `<div class="batch-row">
          <div class="review-head">
            <strong>${escapeHtml(b.source_file)}</strong>
            <span class="pill-badge ${cls}">${escapeHtml(b.status)}</span>
          </div>
          <div class="muted small">${escapeHtml(b.source_type)} &bull; ${fmtDateBR(b.period_start)} a ${fmtDateBR(b.period_end)}</div>
          <div class="small">Extraídas: ${b.total_extracted} &bull; Inseridas: ${b.total_inserted} &bull; Exatas: ${b.total_exact_duplicates} &bull; Possíveis: ${b.total_possible_duplicates}</div>
        </div>`;
      })
      .join("");
  }

  async function handlePdfUpload() {
    const file = $("pdf-file-input").files?.[0];
    const out = $("upload-result");
    if (!file) { showToast("Selecione um PDF primeiro."); return; }
    const base = (CFG.API_BASE_URL || "").replace(/\/$/, "");
    if (!base) { showToast("Configure API_BASE_URL em web/config.js."); return; }

    const fd = new FormData();
    fd.append("file", file);
    fd.append("dry_run", $("pdf-dry-run").checked ? "true" : "false");

    const btn = $("btn-upload-pdf");
    btn.disabled = true;
    out.classList.remove("hidden");
    out.textContent = "Enviando para o FastAPI...";
    try {
      const resp = await fetch(`${base}/api/import/pdf`, {
        method: "POST",
        headers: { Authorization: `Bearer ${state.session.access_token}` },
        body: fd,
      });
      const text = await resp.text();
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${text}`);
      try { out.textContent = JSON.stringify(JSON.parse(text), null, 2); } catch { out.textContent = text; }
      showToast("Processamento concluído!");
      if (!$("pdf-dry-run").checked) await loadDashboardData();
    } catch (err) {
      out.textContent = `Falha ao chamar ${base}/api/import/pdf.\nDetalhe: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  // ---------------- Modal Lançamento ----------------
  function populateModalInvSelect(selectedId = "") {
    const invAssets = getInvAssets();
    const sel = $("m-inv-asset");
    sel.innerHTML = `<option value="">Sem vínculo (apenas extrato)</option>` + invAssets
      .map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`)
      .join("");
    sel.value = selectedId && invAssets.some((a) => a.id === selectedId) ? selectedId : "";
  }

  function updateModalInvImpact() {
    const box = $("m-inv-impact");
    if ($("m-kind").value !== "INVESTMENT" || !state.v7SchemaReady) {
      box.classList.add("hidden");
      return;
    }
    const assetId = $("m-inv-asset").value;
    const asset = getAssetById(assetId);
    if (!asset) {
      box.className = "preview-pill inv";
      box.textContent = "Sem vínculo: entra no extrato, mas não altera nenhum ativo da carteira.";
      box.classList.remove("hidden");
      return;
    }
    const txId = $("m-id").value;
    const txDate = $("m-date").value || todayISO();
    const dir = $("m-dir").value === "IN" ? "IN" : "OUT";
    const amtAbs = Math.round((parseDecimalBR($("m-amount").value || "0") || 0) * 100);
    const newDelta = dir === "OUT" ? amtAbs : -amtAbs;

    const st = getInvestmentStats(asset, todayISO());
    const oldTx = txId ? state.invTxs.find((x) => x.id === txId) : null;
    const oldCountsHere = oldTx && oldTx.patrimonio_asset_id === asset.id && txCountsForInvBase(oldTx.tx_date, st.mode, st.baseDate);
    const oldDelta = oldCountsHere ? -Number(oldTx.amount_cents || 0) : 0;
    const baseBefore = st.estC - oldDelta;

    if (!txCountsForInvBase(txDate, st.mode, st.baseDate)) {
      box.className = "preview-pill warn";
      box.textContent = `Atenção: ${fmtDateBR(txDate)} ≤ base do snapshot (${fmtDateBR(st.baseDate)}). Fica só no histórico (não soma em dobro).`;
      box.classList.remove("hidden");
      return;
    }
    const afterC = baseBefore + newDelta;
    box.className = "preview-pill inv";
    box.textContent = `${asset.name}: ${fmtBRL(baseBefore)} → ${fmtBRL(afterC)} (${fmtBRL(newDelta, true)})`;
    box.classList.remove("hidden");
  }

  function syncModalKindUI() {
    const kind = $("m-kind").value;
    const isDirSelectable = kind === "TRANSFER" || kind === "ASSET" || kind === "INVESTMENT";
    $("m-dir-wrap").classList.toggle("hidden", !isDirSelectable);
    const dirSel = $("m-dir");
    const curDir = dirSel.value || "OUT";
    if (kind === "INVESTMENT") {
      $("m-dir-label").textContent = "Operação (Aporte / Resgate)";
      dirSel.innerHTML = `
        <option value="OUT">Aporte (− da conta / + no invest.)</option>
        <option value="IN">Resgate (+ na conta / − no invest.)</option>
      `;
    } else if (kind === "ASSET") {
      $("m-dir-label").textContent = "Sentido (Compra / Venda)";
      dirSel.innerHTML = `
        <option value="OUT">Compra (− saída)</option>
        <option value="IN">Venda (+ entrada)</option>
      `;
    } else {
      $("m-dir-label").textContent = "Sentido da transferência";
      dirSel.innerHTML = `
        <option value="OUT">Saída (−)</option>
        <option value="IN">Entrada (+)</option>
      `;
    }
    dirSel.value = curDir === "IN" ? "IN" : "OUT";

    const txId = $("m-id").value;
    $("m-asset-shortcut").classList.toggle("hidden", !(kind === "ASSET" && txId));
    const showInvLink = kind === "INVESTMENT" && state.assetsTableReady && state.v7SchemaReady;
    $("m-inv-asset-wrap").classList.toggle("hidden", !showInvLink);
    if (showInvLink) updateModalInvImpact();
    else $("m-inv-impact").classList.add("hidden");
  }

  function openModal(tx = null, prefill = null) {
    $("modal-title").textContent = tx
      ? "Editar lançamento"
      : prefill?.kind === "INVESTMENT"
        ? prefill.direction === "IN" ? "Registrar resgate" : "Registrar aporte"
        : "Novo lançamento manual";
    $("m-id").value = tx ? tx.id : "";
    $("m-date").value = tx ? tx.tx_date : prefill?.tx_date || todayISO();
    $("m-merchant").value = tx ? tx.clean_merchant || tx.raw_description : prefill?.clean_merchant || "";
    $("m-amount").value = tx ? (Math.abs(Number(tx.amount_cents)) / 100).toFixed(2) : "";
    $("m-pm").value = tx ? tx.payment_method : prefill?.payment_method || "PIX";
    $("m-kind").value = tx ? tx.kind : prefill?.kind || "EXPENSE";
    const initialDir = tx
      ? tx.direction || (Number(tx.amount_cents) >= 0 ? "IN" : "OUT")
      : prefill?.direction || "OUT";
    $("m-cat").value = tx?.category_id || prefill?.category_id || "";
    $("m-obs").value = tx?.obs || prefill?.obs || "";
    $("m-delete").classList.toggle("hidden", !tx);
    populateModalInvSelect(tx ? tx.patrimonio_asset_id || "" : prefill?.patrimonio_asset_id || "");
    syncModalKindUI();
    $("m-dir").value = initialDir === "IN" ? "IN" : "OUT";
    updateModalInvImpact();
    $("tx-modal").classList.remove("hidden");
  }

  function closeModal() {
    $("tx-modal").classList.add("hidden");
  }

  async function handleModalSubmit(e) {
    e.preventDefault();
    const id = $("m-id").value;
    const txDate = $("m-date").value;
    const merchant = $("m-merchant").value.trim().toUpperCase();
    const amountAbs = Math.round(parseDecimalBR($("m-amount").value || "0") * 100);
    const pm = $("m-pm").value;
    let kind = $("m-kind").value;
    const catId = $("m-cat").value || null;
    const obs = $("m-obs").value.trim() || null;

    if (!txDate || !merchant || amountAbs <= 0) {
      showToast("Preencha data, descrição e valor > 0.");
      return;
    }

    const transferCatId = getTransferCatId();
    const assetCatId = getAssetCatId();
    if (transferCatId && catId === transferCatId) kind = "TRANSFER";
    if (assetCatId && catId === assetCatId) kind = "ASSET";

    let direction = "OUT";
    if (kind === "INCOME") direction = "IN";
    else if (kind === "TRANSFER" || kind === "ASSET" || kind === "INVESTMENT") {
      direction = $("m-dir").value === "IN" ? "IN" : "OUT";
    }

    const amountCents = direction === "IN" ? amountAbs : -amountAbs;
    const weekStart = calcWeekStart(txDate);
    const canon = merchant.replace(/[^A-Z0-9]+/g, "").slice(0, 24) || "MANUAL";
    const patrimonioAssetId = state.v7SchemaReady && kind === "INVESTMENT" ? ($("m-inv-asset").value || null) : null;

    try {
      if (id) {
        const updatePayload = {
          tx_date: txDate, week_start: weekStart, clean_merchant: merchant, canonical_key: canon,
          amount_cents: amountCents, direction, payment_method: pm, kind, category_id: catId, obs,
          needs_review: false, updated_at: new Date().toISOString(),
        };
        if (state.v7SchemaReady) updatePayload.patrimonio_asset_id = patrimonioAssetId;
        const { error } = await sb.from("transactions").update(updatePayload).eq("id", id);
        if (error) throw error;
        showToast(patrimonioAssetId ? "Lançamento atualizado e vinculado à carteira!" : "Lançamento atualizado!");
      } else {
        const txHashExato = await sha256Hex(`${txDate}|${amountCents}|MANUAL_APP|${merchant}|${Date.now()}`);
        const txHashFlex = await sha256Hex(`${txDate}|${amountCents}|${direction}|${canon}`);
        const insertPayload = {
          user_id: state.session.user.id, tx_date: txDate, week_start: weekStart, amount_cents: amountCents,
          direction, operation_type: `MANUAL ${pm}`, raw_description: merchant, clean_merchant: merchant,
          canonical_key: canon, source_file: "MANUAL_APP", source_page: 1, seq_in_day: 1,
          tx_hash_exato: txHashExato, tx_hash_flexivel: txHashFlex, duplicate_status: "UNIQUE",
          kind, payment_method: pm, category_id: catId, obs, needs_review: false,
        };
        if (state.v7SchemaReady) insertPayload.patrimonio_asset_id = patrimonioAssetId;
        const { error } = await sb.from("transactions").insert(insertPayload);
        if (error) throw error;
        showToast(
          patrimonioAssetId
            ? direction === "OUT" ? "Aporte salvo e somado na carteira!" : "Resgate salvo e descontado da carteira!"
            : "Lançamento manual salvo!"
        );
      }
      closeModal();
      await loadDashboardData();
    } catch (err) {
      console.error(err);
      showToast(`Erro ao salvar: ${err.message}`);
    }
  }

  async function handleModalDelete() {
    const id = $("m-id").value;
    if (!id || !confirm("Excluir este lançamento do Supabase?")) return;
    const { error } = await sb.from("transactions").delete().eq("id", id);
    if (error) { showToast(`Erro ao excluir: ${error.message}`); return; }
    showToast("Lançamento excluído.");
    closeModal();
    await loadDashboardData();
  }

  // ---------------- Modal Patrimônio (valor pago vs quanto vale!) ----------------
  function renderAssetLinkedSection(asset) {
    const sec = $("a-linked-section");
    if (!asset || asset.asset_type !== "INVESTIMENTO" || !state.v7SchemaReady) {
      sec.classList.add("hidden");
      return;
    }
    sec.classList.remove("hidden");
    const st = getInvestmentStats(asset, todayISO());
    $("a-linked-title").textContent = `Movimentações vinculadas (${st.countTotal})`;
    const sumEl = $("a-linked-summary");
    sumEl.classList.remove("hidden");
    sumEl.textContent = `Base ${fmtBRL(st.baseValueC)} (${fmtDateBR(st.baseDate)}) • +${fmtBRL(st.aportesPosBaseC)} • −${fmtBRL(st.resgatesPosBaseC)} = Principal ${fmtBRL(st.principalC)}${st.yieldEstC !== 0 ? ` • Rend. est. ${fmtBRL(st.yieldEstC, true)}` : ""}`;

    const listEl = $("a-linked-list");
    if (!st.linkedTxs.length) {
      listEl.innerHTML = `<p class="muted small" style="margin:0">Nenhum aporte ou resgate filiado ainda. Use <strong>+ Aporte</strong> / <strong>− Resgate</strong> acima ou vincule lançamentos antigos em <em>Análise de investimentos</em>.</p>`;
      return;
    }

    listEl.innerHTML = st.linkedTxs
      .map((tx) => {
        const delta = -Number(tx.amount_cents || 0);
        const counted = txCountsForInvBase(tx.tx_date, st.mode, st.baseDate);
        return `<div class="linked-tx-row ${counted ? "" : "is-hist"}" data-linked-edit="${escapeHtml(tx.id)}">
          <div class="tx-main">
            <div class="tx-merchant" style="font-size:12px">${escapeHtml(tx.clean_merchant || tx.raw_description)}</div>
            <div class="tx-meta">${fmtDateBR(tx.tx_date)} &bull; ${delta >= 0 ? "Aporte" : "Resgate"}${counted ? "" : " • histórico (≤ base)"}</div>
          </div>
          <div style="display:flex;align-items:center;gap:4px">
            <strong class="tx-val ${delta >= 0 ? "txt-pos" : "txt-neg"}" style="font-size:12px">${delta >= 0 ? "+" : ""}${fmtBRL(delta)}</strong>
            <button type="button" class="unlink-btn" title="Desvincular da carteira" data-unlink-tx="${escapeHtml(tx.id)}">✕</button>
          </div>
        </div>`;
      })
      .join("");

    listEl.querySelectorAll("[data-linked-edit]").forEach((row) => {
      row.addEventListener("click", () => {
        const tx = state.invTxs.find((x) => x.id === row.getAttribute("data-linked-edit"));
        if (tx) {
          closeAssetModal();
          openModal(tx);
        }
      });
    });
    listEl.querySelectorAll("[data-unlink-tx]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const txId = btn.getAttribute("data-unlink-tx");
        if (!confirm("Desvincular este lançamento deste investimento?")) return;
        const { error } = await sb
          .from("transactions")
          .update({ patrimonio_asset_id: null, updated_at: new Date().toISOString() })
          .eq("id", txId);
        if (error) { showToast(`Erro: ${error.message}`); return; }
        showToast("Vínculo removido.");
        await loadDashboardData();
        const refreshed = getAssetById(asset.id);
        if (refreshed) renderAssetLinkedSection(refreshed);
      });
    });
  }

  function syncAssetModalUI() {
    const type = $("a-type").value;
    const meta = ASSET_META[type] || ASSET_META.OUTRO;
    const isDebt = type === "DIVIDA";
    const isInv = type === "INVESTIMENTO";
    const invMode = $("a-inv-mode").value || "snapshot";

    $("a-inv-mode-wrap").classList.toggle("hidden", !isInv || !state.v7SchemaReady);
    $("a-inv-mode-hint").textContent = invMode === "ledger"
      ? "Soma todos os aportes e subtrai todos os resgates com data ≥ data-base."
      : "Usa o saldo real da foto e só soma/subtrai lançamentos com data > data da foto (evita duplicidade).";

    const hideMkt = isInv && invMode === "ledger" && state.v7SchemaReady;
    $("a-mkt-wrap").classList.toggle("hidden", hideMkt);
    $("a-values-grid").className = hideMkt ? "" : "grid-2";

    $("a-paid-label").textContent = isDebt
      ? "Valor original (R$)"
      : isInv
        ? invMode === "ledger" ? "Saldo inicial na data-base (R$)" : "Valor inicial / aplicado (R$)"
        : "Valor pago (R$)";
    $("a-mkt-label").textContent = isDebt
      ? "Saldo devedor hoje (R$)"
      : isInv
        ? "Saldo real na foto (R$)"
        : "Quanto vale hoje (R$)";
    $("a-market-value").placeholder = isInv ? "Saldo atual no app (opcional)" : isDebt ? "Saldo atual" : "Opcional (FIPE)";
    $("a-rate-wrap").classList.toggle("hidden", isDebt);
    $("a-rate-val").disabled = $("a-rate-mode").value === "fix";
    if ($("a-rate-mode").value === "fix") $("a-rate-val").value = "0";
    $("a-rate-hint").textContent = meta.hint;

    const hasMkt = !hideMkt && $("a-market-value").value.trim() !== "";
    $("a-val-date-wrap").classList.toggle("hidden", !hasMkt || isDebt);
    if (hasMkt && !$("a-val-date").value) $("a-val-date").value = todayISO();

    const prev = $("a-preview");
    const paidC = Math.round((parseDecimalBR($("a-value").value) || 0) * 100);
    const mktC = hasMkt ? Math.round((parseDecimalBR($("a-market-value").value) || 0) * 100) : 0;
    const baseC = hasMkt && (isInv ? mktC >= 0 : mktC > 0) ? mktC : paidC;

    if (isDebt || (!isInv && baseC <= 0)) {
      prev.classList.add("hidden");
      return;
    }

    const rate = depFromMode($("a-rate-mode").value, $("a-rate-val").value) / 100;
    const editingId = $("a-id").value;
    if (isInv && editingId && state.v7SchemaReady) {
      const existing = getAssetById(editingId);
      if (existing) {
        const draftAsset = {
          ...existing,
          asset_type: "INVESTIMENTO",
          calc_mode: invMode,
          acquisition_date: $("a-date").value || existing.acquisition_date,
          purchase_value_cents: paidC,
          current_value_cents: hasMkt ? mktC : null,
          valuation_date: hasMkt ? ($("a-val-date").value || todayISO()) : null,
          annual_depreciation_pct: depFromMode($("a-rate-mode").value, $("a-rate-val").value),
        };
        const st = getInvestmentStats(draftAsset, todayISO());
        const y1 = Math.round(Math.max(0, st.estC) * Math.pow(1 - rate, 1));
        const y3 = Math.round(Math.max(0, st.estC) * Math.pow(1 - rate, 3));
        prev.className = "preview-pill inv";
        prev.textContent = `Hoje: ${fmtBRL(st.estC)} (Base ${fmtBRL(st.baseValueC)} + mov. ${fmtBRL(st.aportesPosBaseC - st.resgatesPosBaseC, true)}) • +1A: ${fmtBRL(y1)} • +3A: ${fmtBRL(y3)}`;
        prev.classList.remove("hidden");
        return;
      }
    }

    const y1 = Math.round(baseC * Math.pow(1 - rate, 1));
    const y3 = Math.round(baseC * Math.pow(1 - rate, 3));
    const y5 = Math.round(baseC * Math.pow(1 - rate, 5));
    const diffStr = hasMkt && paidC > 0 ? ` (${fmtBRL(mktC - paidC, true)} vs pago)` : "";
    prev.className = `preview-pill${isInv ? " inv" : ""}`;
    prev.textContent = `Estimativa: Hoje ${fmtBRL(baseC)}${diffStr} • +1A: ${fmtBRL(y1)} • +3A: ${fmtBRL(y3)} • +5A: ${fmtBRL(y5)}`;
    prev.classList.remove("hidden");
  }

  function openAssetModal(asset = null, prefill = null) {
    if (!state.assetsTableReady) {
      showToast("Rode primeiro o SQL da tabela patrimonio_assets no Supabase.");
      return;
    }
    $("asset-modal-title").textContent = asset
      ? asset.asset_type === "INVESTIMENTO" ? "Editar investimento" : "Editar bem / ativo"
      : prefill?.asset_type === "INVESTIMENTO" ? "Novo investimento" : "Novo bem ou ativo";
    $("a-id").value = asset ? asset.id : "";
    $("a-source-tx-id").value = asset?.source_tx_id || prefill?.source_tx_id || "";
    $("a-name").value = asset ? asset.name : prefill?.name || "";
    $("a-type").value = asset ? asset.asset_type : prefill?.asset_type || "MOTO";
    $("a-inv-mode").value = asset?.calc_mode === "ledger" ? "ledger" : prefill?.calc_mode || "snapshot";
    const defaultDate =
      prefill?.acquisition_date ||
      (prefill?.asset_type === "INVESTIMENTO" && state.settings?.investments_cutoff_date) ||
      todayISO();
    $("a-date").value = asset ? asset.acquisition_date : defaultDate;
    $("a-value").value = asset
      ? (Number(asset.purchase_value_cents) / 100).toFixed(2)
      : prefill?.purchase_value_cents != null
        ? (Number(prefill.purchase_value_cents) / 100).toFixed(2)
        : $("a-type").value === "INVESTIMENTO" ? "0.00" : "";
    const hasValidMkt = asset?.current_value_cents != null && (asset.asset_type === "INVESTIMENTO" ? Number(asset.current_value_cents) >= 0 : Number(asset.current_value_cents) > 0);
    $("a-market-value").value = hasValidMkt
      ? (Number(asset.current_value_cents) / 100).toFixed(2)
      : "";
    $("a-val-date").value = asset?.valuation_date || "";
    $("a-notes").value = asset?.notes || prefill?.notes || "";

    const srcBadge = $("a-source-badge");
    const srcTxId = $("a-source-tx-id").value;
    if (srcTxId) {
      srcBadge.textContent = `Vinculado ao lançamento do extrato (${fmtDateBR($("a-date").value)})`;
      srcBadge.classList.remove("hidden");
    } else {
      srcBadge.classList.add("hidden");
    }

    if (asset) {
      const d = Number(asset.annual_depreciation_pct || 0);
      if (d > 0) { $("a-rate-mode").value = "dep"; $("a-rate-val").value = String(d); }
      else if (d < 0) { $("a-rate-mode").value = "app"; $("a-rate-val").value = String(Math.abs(d)); }
      else { $("a-rate-mode").value = "fix"; $("a-rate-val").value = "0"; }
    } else {
      const meta = ASSET_META[$("a-type").value] || ASSET_META.MOTO;
      $("a-rate-mode").value = meta.defaultMode;
      $("a-rate-val").value = String(meta.defaultRate);
    }

    $("a-delete").classList.toggle("hidden", !asset);
    syncAssetModalUI();
    renderAssetLinkedSection(asset);
    $("asset-modal").classList.remove("hidden");
  }

  function closeAssetModal() {
    $("asset-modal").classList.add("hidden");
  }

  async function handleAssetSubmit(e) {
    e.preventDefault();
    const id = $("a-id").value;
    const name = $("a-name").value.trim();
    const assetType = $("a-type").value;
    const acqDate = $("a-date").value;
    const isInv = assetType === "INVESTIMENTO";
    const invMode = isInv && state.v7SchemaReady ? ($("a-inv-mode").value || "snapshot") : "snapshot";
    const paidCents = Math.round((parseDecimalBR($("a-value").value || "0") || 0) * 100);
    const mktRaw = $("a-market-value").value.trim();
    const parsedMkt = mktRaw !== "" ? Math.round((parseDecimalBR(mktRaw) || 0) * 100) : null;
    if (parsedMkt != null && parsedMkt < 0) {
      showToast("O valor atual / de mercado não pode ser negativo.");
      return;
    }
    const validMkt = invMode === "ledger" && isInv
      ? null
      : parsedMkt != null && (isInv ? parsedMkt >= 0 : parsedMkt > 0)
        ? parsedMkt
        : null;
    const valDate = validMkt != null ? ($("a-val-date").value || todayISO()) : null;
    const sourceTxId = $("a-source-tx-id").value || null;
    const notes = $("a-notes").value.trim() || null;

    if (!name || !acqDate || (isInv ? paidCents < 0 : paidCents <= 0)) {
      showToast(isInv ? "Preencha nome, data e saldo inicial (≥ 0)." : "Preencha nome, data e valor pago > 0.");
      return;
    }

    const depPct = assetType === "DIVIDA" ? 0 : depFromMode($("a-rate-mode").value, $("a-rate-val").value);
    const payload = {
      user_id: state.session.user.id,
      name,
      asset_type: assetType,
      purchase_value_cents: paidCents,
      current_value_cents: validMkt,
      valuation_date: valDate,
      acquisition_date: acqDate,
      annual_depreciation_pct: depPct,
      notes,
      source_tx_id: sourceTxId,
      is_active: true,
      updated_at: new Date().toISOString(),
    };
    if (state.v7SchemaReady) payload.calc_mode = invMode;

    try {
      const { error } = id
        ? await sb.from("patrimonio_assets").update(payload).eq("id", id)
        : await sb.from("patrimonio_assets").insert(payload);
      if (error) throw error;
      if (isInv && !id) {
        const cutoff = valDate || acqDate || todayISO();
        if (!getInvCutoffDate() || !state.settings?.investments_onboarding_done) {
          localStorage.setItem("fi_inv_cutoff_date", cutoff);
          state.settings = { investments_onboarding_done: true, investments_cutoff_date: cutoff };
          try {
            await saveAppSettings({ investments_onboarding_done: true, investments_cutoff_date: cutoff });
          } catch (sErr) {
            console.warn("Cutoff salvo localmente (app_settings indisponível):", sErr?.message || sErr);
          }
        }
      }
      showToast(id ? "Ativo atualizado!" : "Ativo cadastrado!");
      closeAssetModal();
      await loadDashboardData();
    } catch (err) {
      console.error(err);
      showToast(`Erro ao salvar ativo: ${err.message}`);
    }
  }

  async function handleAssetDelete() {
    const id = $("a-id").value;
    if (!id || !confirm("Remover este bem/ativo do patrimônio?")) return;
    const { error } = await sb.from("patrimonio_assets").delete().eq("id", id);
    if (error) { showToast(`Erro ao excluir: ${error.message}`); return; }
    showToast("Item removido.");
    closeAssetModal();
    await loadDashboardData();
  }

  // ---------------- Navegação & Eventos ----------------
  function renderAll() {
    renderResumo();
    renderPatrimonio();
    renderRevisao();
    renderBatches();
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    closeAllDropdowns();
    document.querySelectorAll(".tab-panel").forEach((s) => s.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    $(`tab-${tabName}`).classList.add("active");
    document.querySelector(`.nav-btn[data-tab="${tabName}"]`).classList.add("active");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function bindEvents() {
    $("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      showAuthError("");
      const btn = $("login-btn");
      btn.disabled = true;
      const { error } = await sb.auth.signInWithPassword({
        email: $("login-email").value.trim(),
        password: $("login-password").value,
      });
      btn.disabled = false;
      if (error) showAuthError(error.message);
    });

    $("btn-logout").addEventListener("click", () => sb.auth.signOut());
    $("btn-refresh").addEventListener("click", loadDashboardData);
    $("btn-theme").addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("fi_theme", next);
    });

    document.querySelectorAll(".nav-btn").forEach((btn) =>
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab")))
    );
    $("review-banner").addEventListener("click", () => switchTab("revisao"));

    $("month-select").addEventListener("change", (e) => { state.selectedMonth = e.target.value; renderResumo(); });
    $("range-select").addEventListener("change", (e) => { state.range = Number(e.target.value); renderResumo(true); });

    ["cats", "pms"].forEach((key) => {
      $(`ms-${key}-btn`).addEventListener("click", (e) => {
        e.stopPropagation();
        const panel = $(`ms-${key}-panel`);
        const isOpen = !panel.classList.contains("hidden");
        closeAllDropdowns();
        if (!isOpen) {
          panel.classList.remove("hidden");
          $(`ms-${key}-btn`).setAttribute("aria-expanded", "true");
        }
      });
    });

    $("filter-cat-options").addEventListener("change", (e) => {
      const inp = e.target.closest("input[data-cat]");
      if (!inp) return;
      const code = inp.getAttribute("data-cat");
      if (inp.checked) state.filterCats.add(code); else state.filterCats.delete(code);
      renderResumo(true);
    });
    $("filter-pm-options").addEventListener("change", (e) => {
      const inp = e.target.closest("input[data-pm]");
      if (!inp) return;
      const pm = inp.getAttribute("data-pm");
      if (inp.checked) state.filterPms.add(pm); else state.filterPms.delete(pm);
      renderResumo(true);
    });
    $("ms-cats-clear").addEventListener("click", () => { state.filterCats.clear(); renderResumo(true); });
    $("ms-pms-clear").addEventListener("click", () => { state.filterPms.clear(); renderResumo(true); });
    $("btn-clear-filters").addEventListener("click", () => { state.filterCats.clear(); state.filterPms.clear(); renderResumo(true); });

    document.addEventListener("click", (e) => {
      if (!e.target.isConnected || e.target.closest(".ms-wrap")) return;
      closeAllDropdowns();
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAllDropdowns(); });

    $("saldo-mode-group").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("saldo-mode-group").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.saldoMode = btn.getAttribute("data-mode");
        renderResumo(true);
      });
    });
    $("chart-type-group").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("chart-type-group").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.chartType = btn.getAttribute("data-chart");
        renderResumo(true);
      });
    });

    // Patrimônio
    $("pat-inv-source-group").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.patInvSource = btn.getAttribute("data-src");
        localStorage.setItem("fi_pat_inv_src", state.patInvSource);
        renderPatrimonio();
      });
    });
    $("pat-month-select")?.addEventListener("change", (e) => {
      state.selectedMonth = e.target.value;
      $("month-select").value = state.selectedMonth;
      renderResumo(true);
      renderPatrimonio();
    });
    $("pat-horizon-group").querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => { state.patHorizon = btn.getAttribute("data-horizon"); renderPatrimonio(); });
    });
    $("btn-add-asset").addEventListener("click", () => openAssetModal(null));
    $("btn-add-inv-quick")?.addEventListener("click", () => openAssetModal(null, { asset_type: "INVESTIMENTO" }));
    $("asset-filter-pills")?.querySelectorAll("[data-af]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.patAssetFilter = btn.getAttribute("data-af");
        renderInvPortfolioBar(todayISO());
        renderAssetsList(todayISO());
      });
    });

    $("btn-toggle-rules").addEventListener("click", () => { state.showRules = !state.showRules; renderRules(); });

    let searchTimer = null;
    ["tx-month-filter", "tx-kind-filter", "tx-cat-filter", "tx-pm-filter", "tx-show-dups"].forEach((id) =>
      $(id).addEventListener("change", () => loadTransactions(true))
    );
    $("tx-search").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadTransactions(true), 260);
    });
    $("btn-tx-more").addEventListener("click", () => loadTransactions(false));

    $("pdf-file-input").addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      $("pdf-file-label").textContent = f ? f.name : "Selecionar arquivo PDF";
    });
    $("btn-upload-pdf").addEventListener("click", handlePdfUpload);

    $("fab-add").addEventListener("click", () => {
      if (state.activeTab === "patrimonio") openAssetModal(null);
      else openModal(null);
    });

    // Modal Lançamento
    $("m-kind").addEventListener("change", () => {
      const transferCatId = getTransferCatId();
      const assetCatId = getAssetCatId();
      const invCatId = getInvCatId();
      if ($("m-kind").value === "TRANSFER" && transferCatId && !$("m-cat").value) $("m-cat").value = transferCatId;
      if ($("m-kind").value === "ASSET" && assetCatId) $("m-cat").value = assetCatId;
      if ($("m-kind").value === "INVESTMENT" && invCatId && !$("m-cat").value) $("m-cat").value = invCatId;
      syncModalKindUI();
    });
    $("m-cat").addEventListener("change", () => {
      const transferCatId = getTransferCatId();
      const assetCatId = getAssetCatId();
      const invCatId = getInvCatId();
      if (transferCatId && $("m-cat").value === transferCatId) { $("m-kind").value = "TRANSFER"; syncModalKindUI(); }
      else if (assetCatId && $("m-cat").value === assetCatId) { $("m-kind").value = "ASSET"; syncModalKindUI(); }
      else if (invCatId && $("m-cat").value === invCatId) { $("m-kind").value = "INVESTMENT"; syncModalKindUI(); }
    });
    ["m-inv-asset", "m-dir", "m-date"].forEach((id) => $(id).addEventListener("change", updateModalInvImpact));
    $("m-amount").addEventListener("input", updateModalInvImpact);
    $("m-new-inv-btn").addEventListener("click", () => {
      closeModal();
      openAssetModal(null, { asset_type: "INVESTIMENTO" });
    });
    $("m-open-asset-btn").addEventListener("click", () => {
      const txId = $("m-id").value;
      const existing = state.assets.find((a) => a.source_tx_id === txId);
      const paidC = Math.round((parseDecimalBR($("m-amount").value || "0") || 0) * 100);
      const prefill = {
        source_tx_id: txId,
        name: $("m-obs").value.trim() || $("m-merchant").value.trim(),
        asset_type: "MOTO",
        acquisition_date: $("m-date").value || todayISO(),
        purchase_value_cents: paidC,
        notes: $("m-obs").value.trim() || `Origem: extrato ${fmtDateBR($("m-date").value)}`,
      };
      closeModal();
      openAssetModal(existing || null, prefill);
    });
    $("modal-close").addEventListener("click", closeModal);
    $("tx-modal").addEventListener("click", (e) => { if (e.target.id === "tx-modal") closeModal(); });
    $("modal-form").addEventListener("submit", handleModalSubmit);
    $("m-delete").addEventListener("click", handleModalDelete);

    // Modal Patrimônio
    $("a-type").addEventListener("change", () => {
      if (!$("a-id").value) {
        const meta = ASSET_META[$("a-type").value] || ASSET_META.OUTRO;
        $("a-rate-mode").value = meta.defaultMode;
        $("a-rate-val").value = String(meta.defaultRate);
        if ($("a-type").value === "INVESTIMENTO" && !$("a-value").value) $("a-value").value = "0.00";
      }
      syncAssetModalUI();
    });
    ["a-inv-mode", "a-rate-mode", "a-value", "a-market-value", "a-rate-val", "a-date", "a-val-date"].forEach((id) => {
      $(id).addEventListener("input", syncAssetModalUI);
      $(id).addEventListener("change", syncAssetModalUI);
    });
    $("a-btn-new-aporte")?.addEventListener("click", () => {
      const a = getAssetById($("a-id").value);
      closeAssetModal();
      openQuickInvTxModal(a, "OUT");
    });
    $("a-btn-new-resgate")?.addEventListener("click", () => {
      const a = getAssetById($("a-id").value);
      closeAssetModal();
      openQuickInvTxModal(a, "IN");
    });
    $("asset-modal-close").addEventListener("click", closeAssetModal);
    $("asset-modal").addEventListener("click", (e) => { if (e.target.id === "asset-modal") closeAssetModal(); });
    $("asset-modal-form").addEventListener("submit", handleAssetSubmit);
    $("a-delete").addEventListener("click", handleAssetDelete);
  }

  async function boot() {
    const savedTheme = localStorage.getItem("fi_theme");
    if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme);

    if (!initClient()) {
      $("login-form").addEventListener("submit", (e) => e.preventDefault());
      $("auth-screen").classList.remove("hidden");
      return;
    }

    bindEvents();

    const applySession = async (session) => {
      state.session = session;
      const logged = Boolean(session);
      $("auth-screen").classList.toggle("hidden", logged);
      $("app-shell").classList.toggle("hidden", !logged);
      if (logged) await loadDashboardData();
    };

    const { data } = await sb.auth.getSession();
    await applySession(data.session);
    sb.auth.onAuthStateChange(async (event, session) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") await applySession(session);
    });
  }

  boot();
})();


// ---------- Registro do Service Worker (PWA) ----------
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((err) => {
      console.warn("SW não registrado:", err?.message || err);
    });
  });
}
