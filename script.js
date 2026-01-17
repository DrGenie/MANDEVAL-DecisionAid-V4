
// MANDEVAL decision aid script – cleaned v12
// Focus: stable workflow + mixed logit support + scenario comparison
// All logic wrapped in an IIFE to avoid global leakage.
(function () {
  'use strict';

  /* =========================================================
     Small DOM helpers
     ========================================================= */
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  /* =========================================================
     Global state
     ========================================================= */
  const state = {
    settings: {
      horizonYears: 1,
      population: 1000000,
      currencyLabel: 'local currency units',
      vslMetric: 'vsl',
      vslValue: 5000000
    },
    config: null,
    costs: null,
    derived: null,
    scenarios: [],
    pinnedScenarioIds: []
  };

  /* =========================================================
     Mixed logit parameters (means and SDs)
     Coverage coefficients: 50% is reference; 70% and 90% explicit.
     ========================================================= */
  const mxlCoefs = {
    AU: {
      mild: {
        ascPolicyA: 0.464,
        ascOptOut: -0.572,
        scopeAll: -0.319,
        exMedRel: -0.157,
        exMedRelPers: -0.267,
        cov70: 0.171,
        cov90: 0.158,
        lives: 0.072
      },
      severe: {
        ascPolicyA: 0.535,
        ascOptOut: -0.694,
        scopeAll: 0.190,
        exMedRel: -0.181,
        exMedRelPers: -0.305,
        cov70: 0.371,
        cov90: 0.398,
        lives: 0.079
      }
    },
    IT: {
      mild: {
        ascPolicyA: 0.625,
        ascOptOut: -0.238,
        scopeAll: -0.276,
        exMedRel: -0.176,
        exMedRelPers: -0.289,
        cov70: 0.185,
        cov90: 0.148,
        lives: 0.039
      },
      severe: {
        ascPolicyA: 0.799,
        ascOptOut: -0.463,
        scopeAll: 0.174,
        exMedRel: -0.178,
        exMedRelPers: -0.207,
        cov70: 0.305,
        cov90: 0.515,
        lives: 0.045
      }
    },
    FR: {
      mild: {
        ascPolicyA: 0.899,
        ascOptOut: 0.307,
        scopeAll: -0.160,
        exMedRel: -0.121,
        exMedRelPers: -0.124,
        cov70: 0.232,
        cov90: 0.264,
        lives: 0.049
      },
      severe: {
        ascPolicyA: 0.884,
        ascOptOut: 0.083,
        scopeAll: -0.019,
        exMedRel: -0.192,
        exMedRelPers: -0.247,
        cov70: 0.267,
        cov90: 0.398,
        lives: 0.052
      }
    }
  };

  const mxlSDs = {
    AU: {
      mild: {
        ascPolicyA: 1.104,
        ascOptOut: 5.340,
        scopeAll: 1.731,
        exMedRel: 0.443,
        exMedRelPers: 1.254,
        cov70: 0.698,
        cov90: 1.689,
        lives: 0.101
      },
      severe: {
        ascPolicyA: 1.019,
        ascOptOut: 5.021,
        scopeAll: 1.756,
        exMedRel: 0.722,
        exMedRelPers: 1.252,
        cov70: 0.641,
        cov90: 1.548,
        lives: 0.103
      }
    },
    IT: {
      mild: {
        ascPolicyA: 1.560,
        ascOptOut: 4.748,
        scopeAll: 1.601,
        exMedRel: 0.718,
        exMedRelPers: 1.033,
        cov70: 0.615,
        cov90: 1.231,
        lives: 0.080
      },
      severe: {
        ascPolicyA: 1.518,
        ascOptOut: 4.194,
        scopeAll: 1.448,
        exMedRel: 0.575,
        exMedRelPers: 1.082,
        cov70: 0.745,
        cov90: 1.259,
        lives: 0.082
      }
    },
    FR: {
      mild: {
        ascPolicyA: 1.560,
        ascOptOut: 4.138,
        scopeAll: 1.258,
        exMedRel: 0.818,
        exMedRelPers: 0.972,
        cov70: 0.550,
        cov90: 1.193,
        lives: 0.081
      },
      severe: {
        ascPolicyA: 1.601,
        ascOptOut: 3.244,
        scopeAll: 1.403,
        exMedRel: 0.690,
        exMedRelPers: 1.050,
        cov70: 0.548,
        cov90: 1.145,
        lives: 0.085
      }
    }
  };

  const NUM_MXL_DRAWS = 1000;
  const coeffNames = [
    'ascPolicyA',
    'ascOptOut',
    'scopeAll',
    'exMedRel',
    'exMedRelPers',
    'cov70',
    'cov90',
    'lives'
  ];

  // Deterministic pseudo-random generator (linear congruential)
  let rngState = 123456789;
  function seededRandom() {
    rngState = (1103515245 * rngState + 12345) % 2147483648;
    return rngState / 2147483648;
  }

  function randStdNormal() {
    // Box–Muller based on seededRandom for reproducibility
    let u = 0, v = 0;
    while (u === 0) u = seededRandom();
    while (v === 0) v = seededRandom();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }

  let standardNormalDraws = [];

  function generateStandardNormalDraws() {
    standardNormalDraws = new Array(NUM_MXL_DRAWS);
    for (let r = 0; r < NUM_MXL_DRAWS; r++) {
      const obj = {};
      coeffNames.forEach(name => {
        obj[name] = randStdNormal();
      });
      standardNormalDraws[r] = obj;
    }
  }

  /* =========================================================
     Mixed logit support computation (2-alternative logit)
     ========================================================= */
  function computeSupportFromMXL(config) {
    if (!config) return null;
    const country = config.country || 'AU';
    const outbreak = config.outbreak || 'mild';

    const meansCountry = mxlCoefs[country];
    const sdsCountry = mxlSDs[country];
    if (!meansCountry || !sdsCountry) return null;

    const mean = meansCountry[outbreak];
    const sd = sdsCountry[outbreak];
    if (!mean || !sd) return null;

    const livesPer100k = config.livesPer100k || 0;
    const scope = config.scope || 'highrisk';
    const exemptions = config.exemptions || 'medical';
    const coverage = config.coverage || 0.5;

    let probSum = 0;

    for (let r = 0; r < NUM_MXL_DRAWS; r++) {
      const z = standardNormalDraws[r];

      const beta = {
        ascPolicyA: mean.ascPolicyA + (sd.ascPolicyA || 0) * z.ascPolicyA,
        ascOptOut: mean.ascOptOut + (sd.ascOptOut || 0) * z.ascOptOut,
        scopeAll: mean.scopeAll + (sd.scopeAll || 0) * z.scopeAll,
        exMedRel: mean.exMedRel + (sd.exMedRel || 0) * z.exMedRel,
        exMedRelPers: mean.exMedRelPers + (sd.exMedRelPers || 0) * z.exMedRelPers,
        cov70: mean.cov70 + (sd.cov70 || 0) * z.cov70,
        cov90: mean.cov90 + (sd.cov90 || 0) * z.cov90,
        lives: mean.lives + (sd.lives || 0) * z.lives
      };

      let uMandate = beta.ascPolicyA;
      let uOptOut = beta.ascOptOut;

      if (scope === 'all') {
        uMandate += beta.scopeAll;
      }

      if (exemptions === 'medrel') {
        uMandate += beta.exMedRel;
      } else if (exemptions === 'medrelpers') {
        uMandate += beta.exMedRelPers;
      }

      if (coverage === 0.7) {
        uMandate += beta.cov70;
      } else if (coverage === 0.9) {
        uMandate += beta.cov90;
      }
      // 50% is baseline.

      uMandate += beta.lives * livesPer100k;

      const diff = uMandate - uOptOut;
      const pMandate = 1 / (1 + Math.exp(-diff));
      probSum += pMandate;
    }

    return probSum / NUM_MXL_DRAWS;
  }

  /* =========================================================
     Core calculations
     ========================================================= */
  function computeDerived(settings, config, costs) {
    if (!config) return null;

    const pop = settings.population || 0;
    const vsl = settings.vslValue || 0;
    const livesPer100k = config.livesPer100k || 0;

    const livesTotal = (livesPer100k / 100000) * pop;
    const benefitMonetary = livesTotal * vsl;

    const costTotal = costs
      ? (costs.itSystems || 0) +
        (costs.comms || 0) +
        (costs.enforcement || 0) +
        (costs.compensation || 0) +
        (costs.admin || 0) +
        (costs.other || 0)
      : 0;

    const netBenefit = benefitMonetary - costTotal;
    const bcr = costTotal > 0 ? benefitMonetary / costTotal : null;

    const support = computeSupportFromMXL(config);

    return {
      livesTotal,
      benefitMonetary,
      costTotal,
      netBenefit,
      bcr,
      support
    };
  }

  /* =========================================================
     Storage
     ========================================================= */
  function persistScenarios() {
    try {
      const payload = {
        scenarios: state.scenarios,
        pinned: state.pinnedScenarioIds
      };
      localStorage.setItem('mandeValScenarios', JSON.stringify(payload));
    } catch (e) {
      // ignore storage errors
    }
  }

  function loadScenarios() {
    try {
      const raw = localStorage.getItem('mandeValScenarios');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      state.scenarios = parsed.scenarios || [];
      state.pinnedScenarioIds = parsed.pinned || [];
    } catch (e) {
      state.scenarios = [];
      state.pinnedScenarioIds = [];
    }
  }

  /* =========================================================
     Tabs
     ========================================================= */
  function initTabs() {
    const links = $$('.tab-link');
    const panels = $$('.tab-panel');

    function activate(tabId) {
      links.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabId);
      });
      panels.forEach(p => {
        p.classList.toggle('active', p.id === tabId);
      });
    }

    links.forEach(btn => {
      btn.addEventListener('click', () => {
        const tabId = btn.dataset.tab;
        if (tabId) activate(tabId);
      });
    });

    // Default to Intro
    activate('introTab');
  }

  /* =========================================================
     Settings
     ========================================================= */
  function readSettingsFromForm() {
    const horizon = parseFloat($('#setting-horizon')?.value || '1') || 1;
    const pop = parseFloat($('#setting-population')?.value || '0') || 0;
    const currency = $('#setting-currency')?.value || 'local currency units';
    const metric = $('#setting-vsl-metric')?.value || 'vsl';
    const vslScheme = $('#setting-vsl-scheme')?.value || 'custom';
    let vslVal = parseFloat($('#setting-vsl')?.value || '0') || 0;

    state.settings = {
      horizonYears: horizon,
      population: pop,
      currencyLabel: currency,
      vslMetric: metric,
      vslValue: vslVal,
      vslScheme: vslScheme
    };
  }

  function applySettingsFromForm() {
    readSettingsFromForm();
    if (state.config) {
      state.derived = computeDerived(state.settings, state.config, state.costs);
    }
    updateAll();
    showToast('Settings applied.', 'success');
  }

  /* =========================================================
     Configuration
     ========================================================= */
  function applyConfigFromForm() {
    const country = $('#cfg-country')?.value || 'AU';
    const outbreak = $('#cfg-outbreak')?.value || 'mild';
    const scope = $('#cfg-scope')?.value || 'highrisk';
    const exemptions = $('#cfg-exemptions')?.value || 'medical';
    const coverageVal = parseFloat($('#cfg-coverage')?.value || '0.5');
    const livesPer100k = parseFloat($('#cfg-lives')?.value || '0') || 0;

    state.config = {
      country,
      outbreak,
      scope,
      exemptions,
      coverage: coverageVal,
      livesPer100k
    };

    state.derived = computeDerived(state.settings, state.config, state.costs);
    updateAll();
    showToast('Configuration applied.', 'success');
  }

  /* =========================================================
     Costs
     ========================================================= */
  function applyCostsFromForm() {
    const itSystems = parseFloat($('#cost-it-systems')?.value || '0') || 0;
    const comms = parseFloat($('#cost-communications')?.value || '0') || 0;
    const enforcement = parseFloat($('#cost-enforcement')?.value || '0') || 0;
    const compensation = parseFloat($('#cost-compensation')?.value || '0') || 0;
    const admin = parseFloat($('#cost-admin')?.value || '0') || 0;
    const other = parseFloat($('#cost-other')?.value || '0') || 0;

    state.costs = {
      itSystems,
      comms,
      enforcement,
      compensation,
      admin,
      other
    };

    state.derived = computeDerived(state.settings, state.config, state.costs);
    updateAll();
    showToast('Costs applied.', 'success');
  }

  /* =========================================================
     Derived summaries & UI updates
     ========================================================= */
  let bcrChart = null;
  let supportChart = null;
  let mrsChart = null;

  function updateConfigSummary() {
    const elCountry = $('#summary-country');
    const elOutbreak = $('#summary-outbreak');
    const elScope = $('#summary-scope');
    const elExemptions = $('#summary-exemptions');
    const elCoverage = $('#summary-coverage');
    const elLives = $('#summary-lives');
    const elSupport = $('#summary-support');
    const elHeadline = $('#headlineRecommendation');

    if (!state.config || !state.derived) {
      if (elCountry) elCountry.textContent = '–';
      if (elOutbreak) elOutbreak.textContent = '–';
      if (elScope) elScope.textContent = '–';
      if (elExemptions) elExemptions.textContent = '–';
      if (elCoverage) elCoverage.textContent = '–';
      if (elLives) elLives.textContent = '–';
      if (elSupport) elSupport.textContent = '–';
      if (elHeadline) {
        elHeadline.textContent =
          'No configuration applied yet. Choose a country, outbreak scenario and design, then click “Apply configuration” to see a summary.';
      }
      return;
    }

    const c = state.config;
    const d = state.derived;

    if (elCountry) elCountry.textContent = countryLabel(c.country);
    if (elOutbreak) elOutbreak.textContent = outbreakLabel(c.outbreak);
    if (elScope) elScope.textContent = scopeLabel(c.scope);
    if (elExemptions) elExemptions.textContent = exemptionsLabel(c.exemptions);
    if (elCoverage) elCoverage.textContent = coverageLabel(c.coverage);
    if (elLives) elLives.textContent = `${c.livesPer100k.toFixed(1)} per 100,000`;
    if (elSupport) elSupport.textContent = formatPercent((d.support || 0) * 100);

    if (elHeadline) {
      const supp = (d.support || 0) * 100;
      const bcr = d.bcr;
      const cur = state.settings.currencyLabel;

      let rating;
      if (supp >= 70 && bcr && bcr >= 1) {
        rating = 'This mandate option combines high predicted public support with a beneficial benefit–cost profile.';
      } else if (supp >= 60 && bcr && bcr >= 1) {
        rating = 'This mandate option has broadly favourable support and a positive benefit–cost profile.';
      } else if (supp < 50 && (!bcr || bcr < 1)) {
        rating = 'This mandate option has limited predicted support and a weak benefit–cost profile – it may be difficult to justify without mitigation measures.';
      } else {
        rating = 'This mandate option involves trade-offs between public support and the economic valuation of lives saved.';
      }

      const costText = d.costTotal > 0
        ? `Indicative implementation cost is about ${formatCurrency(d.costTotal, cur)}.`
        : 'Implementation costs have not yet been entered, so the benefit–cost profile is incomplete.';

      elHeadline.textContent =
        `${rating} Predicted public support is approximately ${formatPercent(supp)}. ` +
        `The monetary valuation of lives saved is about ${formatCurrency(d.benefitMonetary, cur)}. ${costText}`;
    }
  }

  function updateCostSummary() {
    const elTotal = $('#summary-cost-total');
    const elMain = $('#summary-cost-main');
    const cur = state.settings.currencyLabel;

    if (!state.costs) {
      if (elTotal) elTotal.textContent = '–';
      if (elMain) elMain.textContent = '–';
      return;
    }

    const c = state.costs;
    const components = [
      { key: 'itSystems', label: 'Digital systems & infrastructure', value: c.itSystems || 0 },
      { key: 'comms', label: 'Communications & public information', value: c.comms || 0 },
      { key: 'enforcement', label: 'Enforcement & compliance', value: c.enforcement || 0 },
      { key: 'compensation', label: 'Adverse-event monitoring & compensation', value: c.compensation || 0 },
      { key: 'admin', label: 'Administration & programme management', value: c.admin || 0 },
      { key: 'other', label: 'Other mandate-specific costs', value: c.other || 0 }
    ];

    const total = components.reduce((acc, x) => acc + x.value, 0);
    let main = components[0];
    components.forEach(comp => {
      if (comp.value > main.value) main = comp;
    });

    if (elTotal) elTotal.textContent = formatCurrency(total, cur);
    if (elMain) elMain.textContent = total > 0 ? `${main.label} (${formatCurrency(main.value, cur)})` : '–';
  }

  function updateFeasibilityChips() {
    const d = state.derived;
    const chipsRow = $('#feasibility-chips');
    if (!chipsRow) return;

    chipsRow.innerHTML = '';

    if (!d || !state.config) {
      const span = document.createElement('span');
      span.className = 'chip chip-neutral';
      span.textContent = 'No scenario applied yet';
      chipsRow.appendChild(span);
      return;
    }

    const supp = (d.support || 0) * 100;
    let supportLabel = 'Medium';
    let supportClass = 'chip-amber';
    if (supp >= 70) {
      supportLabel = 'High';
      supportClass = 'chip-green';
    } else if (supp < 50) {
      supportLabel = 'Low';
      supportClass = 'chip-red';
    }

    const bcr = d.bcr;
    let bcrLabel = 'Uncertain';
    let bcrClass = 'chip-amber';
    if (bcr != null) {
      if (bcr >= 1.0) {
        bcrLabel = 'Favourable';
        bcrClass = 'chip-green';
      } else if (bcr < 0.8) {
        bcrLabel = 'Weak';
        bcrClass = 'chip-red';
      }
    }

    const costsMissing = !state.costs ||
      !Object.values(state.costs).some(v => (v || 0) > 0);
    const vslMissing = !state.settings.vslValue || state.settings.vslValue <= 0;

    const dataLabelParts = [];
    if (costsMissing) dataLabelParts.push('Costs missing');
    else dataLabelParts.push('Costs entered');
    if (vslMissing) dataLabelParts.push('VSL missing');
    else dataLabelParts.push('VSL set');
    const dataLabel = dataLabelParts.join(' · ');
    const dataClass = costsMissing || vslMissing ? 'chip-amber' : 'chip-green';

    const chipSupport = document.createElement('span');
    chipSupport.className = `chip ${supportClass}`;
    chipSupport.textContent = `Support: ${supportLabel} (${formatPercent(supp)})`;

    const chipBcr = document.createElement('span');
    chipBcr.className = `chip ${bcrClass}`;
    chipBcr.textContent = `BCR: ${bcrLabel}${bcr != null ? ` (${bcr.toFixed(2)})` : ''}`;

    const chipData = document.createElement('span');
    chipData.className = `chip ${dataClass}`;
    chipData.textContent = `Data: ${dataLabel}`;

    chipsRow.appendChild(chipSupport);
    chipsRow.appendChild(chipBcr);
    chipsRow.appendChild(chipData);
  }

  function updateResultsPanel() {
    const d = state.derived;
    const c = state.config;
    const cur = state.settings.currencyLabel;

    const elLivesTotal = $('#result-lives-total');
    const elBenefit = $('#result-benefit-monetary');
    const elCost = $('#result-cost-total');
    const elNet = $('#result-net-benefit');
    const elBcr = $('#result-bcr');
    const elSupport = $('#result-support');
    const elNarrative = $('#resultsNarrative');

    if (!d || !c) {
      if (elLivesTotal) elLivesTotal.textContent = '–';
      if (elBenefit) elBenefit.textContent = '–';
      if (elCost) elCost.textContent = '–';
      if (elNet) elNet.textContent = '–';
      if (elBcr) elBcr.textContent = '–';
      if (elSupport) elSupport.textContent = '–';
      if (elNarrative) {
        elNarrative.textContent =
          'Apply a configuration and, if possible, enter costs to see a narrative summary of cost–benefit performance and model-based public support for the mandate.';
      }
      updateCharts(null);
      updateMRSSection(null);
      updateFeasibilityChips();
      updateScenarioBriefingCurrent();
      return;
    }

    if (elLivesTotal) elLivesTotal.textContent = `${d.livesTotal.toFixed(1)} lives`;
    if (elBenefit) elBenefit.textContent = formatCurrency(d.benefitMonetary, cur);
    if (elCost) elCost.textContent = d.costTotal > 0 ? formatCurrency(d.costTotal, cur) : 'Not yet entered';
    if (elNet) elNet.textContent = formatCurrency(d.netBenefit, cur);
    if (elBcr) elBcr.textContent = d.bcr != null ? d.bcr.toFixed(2) : '–';
    if (elSupport) elSupport.textContent = formatPercent((d.support || 0) * 100);

    if (elNarrative) {
      const supp = (d.support || 0) * 100;
      const costText = d.costTotal > 0
        ? `Total implementation cost is around ${formatCurrency(d.costTotal, cur)}, generating an estimated benefit–cost ratio of ${d.bcr != null ? d.bcr.toFixed(2) : '–'}.`
        : 'Implementation costs have not been entered, so only benefits and support can be interpreted at this stage.';
      const benefitText = `The expected lives-saved parameter implies about ${d.livesTotal.toFixed(1)} lives saved in the exposed population, valued at approximately ${formatCurrency(d.benefitMonetary, cur)}.`;
      elNarrative.textContent = `Predicted public support for this configuration is approximately ${formatPercent(supp)}. ${benefitText} ${costText}`;
    }

    updateCharts(d);
    updateMRSSection(c);
    updateFeasibilityChips();
    updateScenarioBriefingCurrent();
  }

  /* =========================================================
     Charts (benefit–cost, support vs opt-out, MRS)
     ========================================================= */
  function updateCharts(derived) {
    const ctxBcr = $('#bcrChart');
    const ctxSupport = $('#supportChart');

    if (!ctxBcr || !ctxSupport) return;

    if (bcrChart) {
      bcrChart.destroy();
      bcrChart = null;
    }
    if (supportChart) {
      supportChart.destroy();
      supportChart = null;
    }

    if (!derived) return;

    const cur = state.settings.currencyLabel;

    bcrChart = new Chart(ctxBcr, {
      type: 'bar',
      data: {
        labels: ['Benefit', 'Cost', 'Net benefit'],
        datasets: [
          {
            label: `Values (${cur})`,
            data: [
              derived.benefitMonetary || 0,
              derived.costTotal || 0,
              derived.netBenefit || 0
            ]
          }
        ]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${formatCurrency(ctx.parsed.y, cur)}`
            }
          }
        },
        scales: {
          y: {
            ticks: {
              callback: (value) => formatShortCurrency(value, cur)
            }
          }
        }
      }
    });

    const supportPct = ((derived.support || 0) * 100);
    const optOutPct = 100 - supportPct;

    supportChart = new Chart(ctxSupport, {
      type: 'bar',
      data: {
        labels: ['Support mandate', 'Prefer no mandate'],
        datasets: [
          {
            label: 'Share of adults (%)',
            data: [supportPct, optOutPct]
          }
        ]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.parsed.y.toFixed(1)}%`
            }
          }
        },
        scales: {
          y: {
            min: 0,
            max: 100,
            ticks: {
              callback: (value) => `${value}%`
            }
          }
        }
      }
    });
  }

  function updateMRSSection(config) {
    const tableBody = $('#mrs-table tbody');
    const mrsNarr = $('#mrsNarrative');

    if (!tableBody) return;
    tableBody.innerHTML = '';

    if (!config) {
      if (mrsNarr) {
        mrsNarr.textContent =
          'Configure a mandate to see how changes in scope, exemptions or coverage compare to changes in expected lives saved. Positive values indicate changes that reduce acceptability; negative values indicate changes that increase acceptability.';
      }
      if (mrsChart) {
        mrsChart.destroy();
        mrsChart = null;
      }
      return;
    }

    const coefsCountry = mxlCoefs[config.country || 'AU'];
    const coefs = coefsCountry ? coefsCountry[config.outbreak || 'mild'] : null;
    if (!coefs || !coefs.lives) {
      if (mrsNarr) {
        mrsNarr.textContent =
          'Lives-saved equivalents (MRS) are not available because the lives-saved coefficient is missing in the current setting.';
      }
      if (mrsChart) {
        mrsChart.destroy();
        mrsChart = null;
      }
      return;
    }

    const betaLives = coefs.lives;
    const rows = [];

    if (config.scope === 'all') {
      const mrsScope = -coefs.scopeAll / betaLives;
      rows.push({
        attribute: 'High-risk occupations → all occupations & public spaces',
        value: mrsScope
      });
    }
    if (config.exemptions === 'medrel') {
      const mrsExMedRel = -coefs.exMedRel / betaLives;
      rows.push({
        attribute: 'Medical only → medical + religious',
        value: mrsExMedRel
      });
    } else if (config.exemptions === 'medrelpers') {
      const mrsExMedRelPers = -coefs.exMedRelPers / betaLives;
      rows.push({
        attribute: 'Medical only → medical + religious + personal belief',
        value: mrsExMedRelPers
      });
    }
    if (config.coverage === 0.7) {
      const mrsCov70 = -coefs.cov70 / betaLives;
      rows.push({
        attribute: '50% → 70% vaccinated (lifting threshold)',
        value: mrsCov70
      });
    } else if (config.coverage === 0.9) {
      const mrsCov90 = -coefs.cov90 / betaLives;
      rows.push({
        attribute: '50% → 90% vaccinated (lifting threshold)',
        value: mrsCov90
      });
    }

    if (!rows.length) {
      if (mrsNarr) {
        mrsNarr.textContent =
          'Under the current configuration there is no attribute change to contrast, so lives-saved equivalents (MRS) are not displayed.';
      }
      if (mrsChart) {
        mrsChart.destroy();
        mrsChart = null;
      }
      return;
    }

    rows.forEach(row => {
      const tr = document.createElement('tr');
      const tdAttr = document.createElement('td');
      const tdVal = document.createElement('td');
      const tdInterp = document.createElement('td');

      tdAttr.textContent = row.attribute;
      tdVal.textContent = row.value.toFixed(1);

      if (row.value >= 0) {
        tdInterp.textContent =
          `This change is as demanding in preference terms as losing about ${row.value.toFixed(1)} expected lives saved per 100,000.`;
      } else {
        tdInterp.textContent =
          `This change is viewed as favourable, similar to gaining about ${Math.abs(row.value).toFixed(1)} expected lives saved per 100,000.`;
      }

      tr.appendChild(tdAttr);
      tr.appendChild(tdVal);
      tr.appendChild(tdInterp);
      tableBody.appendChild(tr);
    });

    if (mrsNarr) {
      mrsNarr.textContent =
        'Lives-saved equivalents interpret how strongly people care about mandate design features in terms of “extra lives saved per 100,000 people”. Positive values reflect changes that reduce acceptability; negative values reflect changes that increase acceptability.';
    }

    const ctxMRS = $('#mrsChart');
    if (!ctxMRS) return;

    if (mrsChart) {
      mrsChart.destroy();
      mrsChart = null;
    }

    mrsChart = new Chart(ctxMRS, {
      type: 'bar',
      data: {
        labels: rows.map(r => r.attribute),
        datasets: [
          {
            label: 'Lives-saved equivalent (per 100,000)',
            data: rows.map(r => r.value)
          }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => `${ctx.parsed.x.toFixed(1)} lives per 100,000`
            }
          }
        }
      }
    });
  }

  /* =========================================================
     Scenarios (save, pin, table + comparison)
     ========================================================= */
  function saveScenario() {
    if (!state.config || !state.derived) {
      showToast('Please apply a configuration before saving a scenario.', 'warning');
      return;
    }

    const notes = $('#scenario-notes')?.value || '';

    const scenario = {
      id: state.scenarios.length ? Math.max(...state.scenarios.map(s => s.id)) + 1 : 1,
      timestamp: new Date().toISOString(),
      settings: { ...state.settings },
      config: { ...state.config },
      costs: state.costs ? { ...state.costs } : null,
      derived: { ...state.derived },
      notes
    };

    state.scenarios.push(scenario);
    persistScenarios();
    rebuildScenariosTable();
    rebuildPinnedComparison();
    populateScenarioBriefing(scenario);
    showToast('Scenario saved.', 'success');
  }

  function togglePinScenario(id) {
    const idx = state.pinnedScenarioIds.indexOf(id);
    if (idx >= 0) {
      state.pinnedScenarioIds.splice(idx, 1);
    } else {
      if (state.pinnedScenarioIds.length >= 3) {
        showToast('You can pin up to three scenarios at a time.', 'warning');
        return;
      }
      state.pinnedScenarioIds.push(id);
    }
    persistScenarios();
    rebuildScenariosTable();
    rebuildPinnedComparison();
  }

  function rebuildScenariosTable() {
    const tbody = $('#scenarios-table-body');
    if (!tbody) return;

    tbody.innerHTML = '';

    if (!state.scenarios.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 11;
      td.textContent = 'No saved scenarios yet. Apply a configuration and click “Save scenario”.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    state.scenarios.forEach((s, idx) => {
      const tr = document.createElement('tr');

      const d = s.derived || {};
      const c = s.config;
      const cur = s.settings.currencyLabel;

      const pinTd = document.createElement('td');
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'btn-pin';
      const pinned = state.pinnedScenarioIds.includes(s.id);
      pinBtn.textContent = pinned ? '★' : '☆';
      pinBtn.title = pinned ? 'Unpin from comparison' : 'Pin for comparison';
      pinBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        togglePinScenario(s.id);
      });
      pinTd.appendChild(pinBtn);
      tr.appendChild(pinTd);

      const cells = [
        idx + 1,
        countryLabel(c.country),
        outbreakLabel(c.outbreak),
        scopeLabel(c.scope),
        exemptionsLabel(c.exemptions),
        coverageLabel(c.coverage),
        c.livesPer100k.toFixed(1),
        d.livesTotal != null ? d.livesTotal.toFixed(1) : '–',
        d.benefitMonetary != null ? formatShortCurrency(d.benefitMonetary, cur) : '–',
        d.costTotal != null ? formatShortCurrency(d.costTotal, cur) : '–',
        d.netBenefit != null ? formatShortCurrency(d.netBenefit, cur) : '–',
        d.bcr != null ? d.bcr.toFixed(2) : '–',
        formatPercent((d.support || 0) * 100)
      ];

      cells.forEach(val => {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      });

      const costsMissing = !s.costs ||
        !Object.values(s.costs).some(v => (v || 0) > 0);
      const vslMissing = !s.settings.vslValue || s.settings.vslValue <= 0;

      if (costsMissing || vslMissing) {
        tr.classList.add('scenario-incomplete');
        tr.title = 'Costs and/or VSL missing – BCR may be undefined.';
      }

      tr.addEventListener('click', () => {
        populateScenarioBriefing(s);
      });

      tbody.appendChild(tr);
    });
  }

  function rebuildPinnedComparison() {
    const container = $('#pinned-scenarios');
    if (!container) return;

    container.innerHTML = '';

    if (!state.pinnedScenarioIds.length) {
      const p = document.createElement('p');
      p.className = 'small-muted';
      p.textContent = 'Pin up to three scenarios in the table below to compare them side by side.';
      container.appendChild(p);
      return;
    }

    const pinned = state.scenarios.filter(s => state.pinnedScenarioIds.includes(s.id));
    if (!pinned.length) {
      const p = document.createElement('p');
      p.className = 'small-muted';
      p.textContent = 'Pinned scenarios could not be found – they may have been deleted.';
      container.appendChild(p);
      return;
    }

    const table = document.createElement('table');
    table.className = 'table table-compact';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['Field'].concat(pinned.map(s => `Scenario ${s.id}`)).forEach(txt => {
      const th = document.createElement('th');
      th.textContent = txt;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    const rowsDef = [
      {
        label: 'Country / outbreak',
        extract: (s) => `${countryLabel(s.config.country)} – ${outbreakLabel(s.config.outbreak)}`
      },
      {
        label: 'Scope / exemptions / coverage',
        extract: (s) => `${scopeLabel(s.config.scope)}; ${exemptionsLabel(s.config.exemptions)}; ${coverageLabel(s.config.coverage)}`
      },
      {
        label: 'Lives per 100,000',
        extract: (s) => s.config.livesPer100k.toFixed(1)
      },
      {
        label: 'Lives total',
        extract: (s) => s.derived && s.derived.livesTotal != null ? s.derived.livesTotal.toFixed(1) : '–'
      },
      {
        label: 'Benefit / cost / net benefit',
        extract: (s) => {
          const d = s.derived || {};
          const cur = s.settings.currencyLabel;
          return [
            formatShortCurrency(d.benefitMonetary || 0, cur),
            formatShortCurrency(d.costTotal || 0, cur),
            formatShortCurrency(d.netBenefit || 0, cur)
          ].join(' / ');
        }
      },
      {
        label: 'BCR',
        extract: (s) => s.derived && s.derived.bcr != null ? s.derived.bcr.toFixed(2) : '–'
      },
      {
        label: 'Support (%)',
        extract: (s) => formatPercent(((s.derived && s.derived.support) || 0) * 100)
      }
    ];

    const tbody = document.createElement('tbody');
    rowsDef.forEach(rowDef => {
      const tr = document.createElement('tr');
      const tdLabel = document.createElement('td');
      tdLabel.textContent = rowDef.label;
      tr.appendChild(tdLabel);

      pinned.forEach(s => {
        const td = document.createElement('td');
        td.textContent = rowDef.extract(s);
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    container.appendChild(table);
  }

  /* =========================================================
     Briefings and AI prompt
     ========================================================= */
  function populateScenarioBriefing(scenario) {
    const txt = $('#scenario-briefing-text');
    if (!txt) return;
    const c = scenario.config;
    const d = scenario.derived;
    const cur = scenario.settings.currencyLabel;
    const supp = (d.support || 0) * 100;

    const text =
      `Country: ${countryLabel(c.country)}; outbreak scenario: ${outbreakLabel(c.outbreak)}.\n` +
      `Mandate scope: ${scopeLabel(c.scope)}; exemption policy: ${exemptionsLabel(c.exemptions)}; coverage threshold to lift mandate: ${coverageLabel(c.coverage)}.\n` +
      `Expected lives saved: ${c.livesPer100k.toFixed(1)} per 100,000 people, implying around ${d.livesTotal.toFixed(1)} lives saved in the exposed population.\n` +
      `Monetary benefit of lives saved (using the chosen value-per-life metric): ${formatCurrency(d.benefitMonetary, cur)}.\n` +
      `Total implementation cost (as entered): ${formatCurrency(d.costTotal, cur)}, giving a net benefit of ${formatCurrency(d.netBenefit, cur)} and a benefit–cost ratio of ${d.bcr != null ? d.bcr.toFixed(2) : 'not yet defined'}.\n` +
      `Model-based predicted public support for this mandate is approximately ${formatPercent(supp)}.\n` +
      (scenario.notes ? `Notes / context: ${scenario.notes}\n` : '') +
      `Interpretation: This summary can be pasted directly into emails or briefing documents and should be read alongside qualitative, ethical and legal considerations that are not captured in the DCE or the simple economic valuation used here.`;

    txt.value = text;
  }

  function updateScenarioBriefingCurrent() {
    const txt = $('#scenario-briefing-text');
    if (!txt) return;

    if (!state.config || !state.derived) {
      txt.value =
        'Once you apply a configuration (and optionally enter costs), this box will show a short, plain-language summary of the current scenario ready to copy into emails or reports.';
      return;
    }

    const c = state.config;
    const d = state.derived;
    const cur = state.settings.currencyLabel;
    const supp = (d.support || 0) * 100;

    const text =
      `Current configuration – ${countryLabel(c.country)}, ${outbreakLabel(c.outbreak)}.\n` +
      `Scope: ${scopeLabel(c.scope)}; exemptions: ${exemptionsLabel(c.exemptions)}; coverage threshold: ${coverageLabel(c.coverage)}.\n` +
      `Expected lives saved: ${c.livesPer100k.toFixed(1)} per 100,000 people, ≈${d.livesTotal.toFixed(1)} lives saved in the exposed population.\n` +
      `Monetary value of lives saved: ${formatCurrency(d.benefitMonetary, cur)}.\n` +
      `Implementation cost (if entered): ${formatCurrency(d.costTotal, cur)}; net benefit: ${formatCurrency(d.netBenefit, cur)}; BCR: ${d.bcr != null ? d.bcr.toFixed(2) : 'not yet defined'}.\n` +
      `Predicted public support: ${formatPercent(supp)}.\n` +
      `Use this text as a starting point and add context on feasibility, distributional impacts and ethical considerations.`;

    txt.value = text;
  }

  function updateBriefingTemplate() {
    const el = $('#briefing-template');
    if (!el) return;

    if (!state.config || !state.derived) {
      el.value =
        'Apply a configuration and enter costs to auto-populate a briefing template based on the current scenario.';
      return;
    }

    const c = state.config;
    const d = state.derived;
    const s = state.settings;
    const supp = (d.support || 0) * 100;
    const cur = s.currencyLabel;

    const text =
      `Purpose\n` +
      `Summarise the expected public support, epidemiological benefits and indicative economic value of a specific COVID-19 vaccine mandate configuration in ${countryLabel(c.country)} under a ${outbreakLabel(c.outbreak).toLowerCase()} scenario.\n\n` +
      `Mandate configuration\n` +
      `• Country: ${countryLabel(c.country)}\n` +
      `• Outbreak scenario: ${outbreakLabel(c.outbreak)}\n` +
      `• Mandate scope: ${scopeLabel(c.scope)}\n` +
      `• Exemption policy: ${exemptionsLabel(c.exemptions)}\n` +
      `• Coverage requirement to lift mandate: ${coverageLabel(c.coverage)}\n` +
      `• Expected lives saved: ${c.livesPer100k.toFixed(1)} per 100,000 people\n\n` +
      `Epidemiological benefit and monetary valuation\n` +
      `• Exposed population: ${s.population.toLocaleString()} people\n` +
      `• Total lives saved (model input × population): ${d.livesTotal.toFixed(1)}\n` +
      `• Value per life saved (VSL or related metric): ${formatCurrency(s.vslValue, cur)}\n` +
      `• Monetary value of lives saved: ${formatCurrency(d.benefitMonetary, cur)}\n\n` +
      `Costs and benefit–cost profile\n` +
      `• Total implementation cost (as entered): ${formatCurrency(d.costTotal, cur)}\n` +
      `• Net benefit (benefit – cost): ${formatCurrency(d.netBenefit, cur)}\n` +
      `• Benefit–cost ratio (BCR): ${d.bcr != null ? d.bcr.toFixed(2) : 'not yet defined'}\n\n` +
      `Model-based public support\n` +
      `• Predicted public support for this mandate configuration: ${formatPercent(supp)}\n\n` +
      `Interpretation (to be tailored)\n` +
      `This configuration appears to offer ${d.bcr != null && d.bcr >= 1 ? 'a favourable' : 'an uncertain'} balance between epidemiological benefit and implementation cost, with predicted public support at around ${formatPercent(supp)}. These results should be interpreted alongside distributional, ethical and legal considerations that are not captured in the DCE or the simple economic valuation used here.`;

    el.value = text;
  }

  function updateAiPrompt() {
    const el = $('#ai-prompt');
    if (!el) return;

    if (!state.config || !state.derived) {
      el.value =
        'Apply a configuration and enter costs to auto-generate an AI prompt for Copilot or ChatGPT based on the current scenario.';
      return;
    }

    const c = state.config;
    const d = state.derived;
    const s = state.settings;
    const supp = (d.support || 0) * 100;
    const cur = s.currencyLabel;

    const prompt =
      `You are helping a public health policy team design a COVID-19 vaccine mandate.\n\n` +
      `CURRENT MANDATE CONFIGURATION\n` +
      `- Country: ${countryLabel(c.country)}\n` +
      `- Outbreak scenario: ${outbreakLabel(c.outbreak)}\n` +
      `- Scope: ${scopeLabel(c.scope)}\n` +
      `- Exemption policy: ${exemptionsLabel(c.exemptions)}\n` +
      `- Coverage threshold to lift mandate: ${coverageLabel(c.coverage)}\n` +
      `- Expected lives saved: ${c.livesPer100k.toFixed(1)} per 100,000 people\n\n` +
      `SETTINGS\n` +
      `- Analysis horizon: ${s.horizonYears} year(s)\n` +
      `- Population covered: ${s.population.toLocaleString()} people\n` +
      `- Currency label: ${cur}\n` +
      `- Value per life saved (VSL or related metric): ${formatCurrency(s.vslValue, cur)}\n\n` +
      `COST–BENEFIT SUMMARY FOR CURRENT CONFIGURATION\n` +
      `- Total implementation cost: ${formatCurrency(d.costTotal, cur)}\n` +
      `- Estimated total lives saved: ${d.livesTotal.toFixed(1)}\n` +
      `- Monetary benefit of lives saved: ${formatCurrency(d.benefitMonetary, cur)}\n` +
      `- Net benefit: ${formatCurrency(d.netBenefit, cur)}\n` +
      `- Benefit–cost ratio (BCR): ${d.bcr != null ? d.bcr.toFixed(2) : 'not yet defined'}\n` +
      `- Predicted public support (from mixed logit model): ${formatPercent(supp)}\n\n` +
      `TASK FOR YOU:\n` +
      `Draft a short, neutral and clear policy briefing that:\n` +
      `1. Summarises this mandate option in plain language.\n` +
      `2. Highlights the trade-offs between public health impact, costs and public support.\n` +
      `3. Flags key uncertainties or assumptions.\n` +
      `4. Suggests up to three points for ministers or senior officials to consider when comparing this option with alternatives.\n\n` +
      `Use British spelling and keep the tone suitable for a government briefing.`;

    el.value = prompt;
  }

  /* =========================================================
     Exports (CSV + Word)
     ========================================================= */
  function exportScenarios(kind) {
    if (!state.scenarios.length) {
      showToast('No scenarios to export.', 'warning');
      return;
    }

    const header = [
      'id',
      'country',
      'outbreak',
      'scope',
      'exemptions',
      'coverage',
      'lives_per_100k',
      'lives_total',
      'benefit',
      'cost',
      'net_benefit',
      'bcr',
      'support',
      'currency',
      'timestamp',
      'notes'
    ];

    const rows = state.scenarios.map(s => {
      const c = s.config;
      const d = s.derived || {};
      const cur = s.settings.currencyLabel;
      return [
        s.id,
        countryLabel(c.country),
        outbreakLabel(c.outbreak),
        scopeLabel(c.scope),
        exemptionsLabel(c.exemptions),
        coverageLabel(c.coverage),
        c.livesPer100k,
        d.livesTotal || '',
        d.benefitMonetary || '',
        d.costTotal || '',
        d.netBenefit || '',
        d.bcr != null ? d.bcr : '',
        (d.support || 0),
        cur,
        s.timestamp,
        s.notes || ''
      ];
    });

    const csvLines = [
      header.join(','),
      ...rows.map(r => r.map(v => (typeof v === 'string' ? `"${v.replace(/"/g, '""')}"` : v)).join(','))
    ];
    const csvContent = csvLines.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });

    if (kind === 'csv' || kind === 'excel' || kind === 'pdf') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        kind === 'excel'
          ? 'mandeval_scenarios.xlsx.csv'
          : kind === 'pdf'
            ? 'mandeval_scenarios_summary.csv'
            : 'mandeval_scenarios.csv';
      a.click();
      URL.revokeObjectURL(url);
      const msg =
        kind === 'excel'
          ? 'Scenarios exported as CSV (Excel-readable).'
          : kind === 'pdf'
            ? 'Summary data exported as CSV for use in PDF/reporting tools.'
            : 'Scenarios exported as CSV.';
      showToast(msg, 'success');
      return;
    }

    if (kind === 'word') {
      exportScenariosAsWord();
    }
  }

  function exportScenariosAsWord() {
    const title = 'MANDEVAL – Vaccine Mandate Scenario Briefings';
    const now = new Date().toLocaleString();

    let htmlDoc = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: Calibri, Arial, sans-serif; font-size: 11pt; color: #1f2933; }
  h1 { font-size: 16pt; margin-bottom: 4pt; }
  h2 { font-size: 13pt; margin-top: 12pt; margin-bottom: 4pt; }
  h3 { font-size: 11pt; margin-top: 8pt; margin-bottom: 3pt; }
  p { margin: 2pt 0; }
  ul { margin: 0 0 4pt 18pt; padding: 0; }
  li { margin: 0 0 2pt 0; }
  .meta { font-size: 9pt; color: #6b7280; margin-bottom: 8pt; }
  .section { margin-bottom: 10pt; }
  .label { font-weight: bold; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p class="meta">Generated on ${escapeHtml(now)}. Each scenario is based on mixed logit preference estimates and user-entered settings in the MANDEVAL tool.</p>
`;

    state.scenarios.forEach(s => {
      const c = s.config;
      const d = s.derived || {};
      const set = s.settings || state.settings;
      const cur = set.currencyLabel;
      const supp = (d.support || 0) * 100;

      htmlDoc += `<div class="section">`;
      htmlDoc += `<h2>Scenario ${s.id}: ${escapeHtml(countryLabel(c.country))} – ${escapeHtml(outbreakLabel(c.outbreak))}</h2>`;
      htmlDoc += `<p><span class="label">Time stamp:</span> ${escapeHtml(s.timestamp)}</p>`;

      htmlDoc += `<h3>Mandate configuration</h3><ul>`;
      htmlDoc += `<li><span class="label">Scope:</span> ${escapeHtml(scopeLabel(c.scope))}</li>`;
      htmlDoc += `<li><span class="label">Exemptions:</span> ${escapeHtml(exemptionsLabel(c.exemptions))}</li>`;
      htmlDoc += `<li><span class="label">Coverage requirement to lift mandate:</span> ${escapeHtml(coverageLabel(c.coverage))}</li>`;
      htmlDoc += `<li><span class="label">Expected lives saved:</span> ${c.livesPer100k.toFixed(1)} per 100,000 people</li>`;
      htmlDoc += `<li><span class="label">Population covered:</span> ${set.population.toLocaleString()} people</li>`;
      htmlDoc += `</ul>`;

      htmlDoc += `<h3>Epidemiological benefit and monetary valuation</h3><ul>`;
      htmlDoc += `<li><span class="label">Total lives saved (approx.):</span> ${d.livesTotal ? d.livesTotal.toFixed(1) : '–'} lives</li>`;
      htmlDoc += `<li><span class="label">Value per life saved:</span> ${formatCurrency(set.vslValue, cur)}</li>`;
      htmlDoc += `<li><span class="label">Monetary benefit of lives saved:</span> ${formatCurrency(d.benefitMonetary || 0, cur)}</li>`;
      htmlDoc += `</ul>`;

      htmlDoc += `<h3>Costs and benefit–cost profile</h3><ul>`;
      htmlDoc += `<li><span class="label">Total implementation cost (as entered):</span> ${formatCurrency(d.costTotal || 0, cur)}</li>`;
      htmlDoc += `<li><span class="label">Net benefit (benefit – cost):</span> ${formatCurrency(d.netBenefit || 0, cur)}</li>`;
      htmlDoc += `<li><span class="label">Benefit–cost ratio (BCR):</span> ${d.bcr != null ? d.bcr.toFixed(2) : 'not yet defined'}</li>`;
      htmlDoc += `</ul>`;

      htmlDoc += `<h3>Model-based public support</h3><ul>`;
      htmlDoc += `<li><span class="label">Predicted public support:</span> ${formatPercent(supp)}</li>`;
      htmlDoc += `</ul>`;

      if (s.notes) {
        htmlDoc += `<h3>Notes / context</h3>`;
        htmlDoc += `<p>${escapeHtml(s.notes)}</p>`;
      }

      htmlDoc += `<h3>Interpretation (for policy discussion)</h3>`;
      htmlDoc += `<p>This scenario combines the model-based estimate of public support with a simple valuation of lives saved and indicative implementation costs. `;
      htmlDoc += `Predicted support of ${formatPercent(supp)} should be interpreted as an indicative acceptance level under the stated outbreak scenario and mandate design, not as a forecast. `;
      htmlDoc += `Net benefit and the benefit–cost ratio summarise the trade-off between epidemiological benefit and implementation cost, but do not capture important `;
      htmlDoc += `ethical, legal, distributional or political considerations. These figures should therefore be read alongside qualitative judgments and stakeholder input.</p>`;
      htmlDoc += `</div>`;
    });

    htmlDoc += `<p class="meta">Note: All figures depend on the assumptions entered into MANDEVAL (population, value per life saved, cost inputs). For formal regulatory appraisal, the underlying data and assumptions should be checked and documented in a technical annex.</p>`;
    htmlDoc += `</body></html>`;

    const blobDoc = new Blob([htmlDoc], {
      type: 'application/msword;charset=utf-8;'
    });
    const url = URL.createObjectURL(blobDoc);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mandeval_scenarios_briefing.doc';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Word briefing downloaded (ready to print or edit).', 'success');
  }

  /* =========================================================
     Misc helpers: formatting, labels, toasts, copy
     ========================================================= */
  function formatCurrency(value, currencyLabel) {
    const v = typeof value === 'number' ? value : 0;
    if (!isFinite(v)) return `${currencyLabel} ?`;
    const abs = Math.abs(v);
    let formatted;
    if (abs >= 1e9) {
      formatted = (v / 1e9).toFixed(2) + ' B';
    } else if (abs >= 1e6) {
      formatted = (v / 1e6).toFixed(2) + ' M';
    } else if (abs >= 1e3) {
      formatted = (v / 1e3).toFixed(1) + ' K';
    } else {
      formatted = v.toFixed(0);
    }
    return `${currencyLabel} ${formatted}`;
  }

  function formatShortCurrency(value, currencyLabel) {
    const v = typeof value === 'number' ? value : 0;
    const abs = Math.abs(v);
    if (!isFinite(v)) return '?';
    if (abs >= 1e9) return (v / 1e9).toFixed(1) + 'B';
    if (abs >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (abs >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return v.toFixed(0);
  }

  function formatPercent(value) {
    if (value == null || !isFinite(value)) return '–';
    return `${value.toFixed(1)}%`;
  }

  function countryLabel(code) {
    if (code === 'AU') return 'Australia';
    if (code === 'FR') return 'France';
    if (code === 'IT') return 'Italy';
    return code || '–';
  }

  function outbreakLabel(code) {
    if (code === 'mild') return 'Mild / endemic';
    if (code === 'severe') return 'Severe outbreak';
    return code || '–';
  }

  function scopeLabel(code) {
    if (code === 'highrisk') return 'High-risk occupations only';
    if (code === 'all') return 'All occupations & public spaces';
    return code || '–';
  }

  function exemptionsLabel(code) {
    if (code === 'medical') return 'Medical only';
    if (code === 'medrel') return 'Medical + religious';
    if (code === 'medrelpers') return 'Medical + religious + personal belief';
    return code || '–';
  }

  function coverageLabel(val) {
    if (val === 0.5 || String(val) === '0.5') return '50% population vaccinated';
    if (val === 0.7 || String(val) === '0.7') return '70% population vaccinated';
    if (val === 0.9 || String(val) === '0.9') return '90% population vaccinated';
    return String(val);
  }

  function showToast(message, type = 'info') {
    const container = $('#toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast';

    if (type === 'success') toast.classList.add('toast-success');
    else if (type === 'warning') toast.classList.add('toast-warning');
    else if (type === 'error') toast.classList.add('toast-error');

    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 500);
    }, 4000);
  }

  function copyFromTextarea(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const text = el.value || '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast('Text copied to clipboard.', 'success'),
        () => fallbackCopy(el)
      );
    } else {
      fallbackCopy(el);
    }
  }

  function fallbackCopy(el) {
    el.select();
    el.setSelectionRange(0, 99999);
    document.execCommand('copy');
    showToast('Text copied to clipboard.', 'success');
  }

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /* =========================================================
     Global update orchestrator
     ========================================================= */
  function updateAll() {
    if (state.config && !state.derived) {
      state.derived = computeDerived(state.settings, state.config, state.costs);
    }
    updateConfigSummary();
    updateCostSummary();
    updateResultsPanel();
    rebuildScenariosTable();
    rebuildPinnedComparison();
    updateBriefingTemplate();
    updateAiPrompt();
  }

  /* =========================================================
     Event wiring
     ========================================================= */
  function attachEventHandlers() {
    const btnApplySettings = $('#btn-save-settings');
    if (btnApplySettings) {
      btnApplySettings.addEventListener('click', applySettingsFromForm);
    }

    const btnApplyConfig = $('#btn-apply-config');
    if (btnApplyConfig) {
      btnApplyConfig.addEventListener('click', applyConfigFromForm);
    }

    const btnApplyCosts = $('#btn-apply-costs');
    if (btnApplyCosts) {
      btnApplyCosts.addEventListener('click', applyCostsFromForm);
    }

    const btnSaveScenario = $('#btn-save-scenario');
    if (btnSaveScenario) {
      btnSaveScenario.addEventListener('click', saveScenario);
    }

    const btnCopyBriefing = $('#btn-copy-briefing');
    if (btnCopyBriefing) {
      btnCopyBriefing.addEventListener('click', () => copyFromTextarea('scenario-briefing-text'));
    }

    const btnCopyBriefingTemplate = $('#btn-copy-briefing-template');
    if (btnCopyBriefingTemplate) {
      btnCopyBriefingTemplate.addEventListener('click', () => copyFromTextarea('briefing-template'));
    }

    const btnCopyAiPrompt = $('#btn-copy-ai-prompt');
    if (btnCopyAiPrompt) {
      btnCopyAiPrompt.addEventListener('click', () => copyFromTextarea('ai-prompt'));
    }

    const btnOpenAi = $('#btn-open-ai');
    if (btnOpenAi) {
      btnOpenAi.addEventListener('click', () => {
        window.open('https://copilot.microsoft.com/', '_blank');
      });
    }

    const btnExportExcel = $('#btn-export-excel');
    if (btnExportExcel) {
      btnExportExcel.addEventListener('click', () => exportScenarios('excel'));
    }

    const btnExportCsv = $('#btn-export-csv');
    if (btnExportCsv) {
      btnExportCsv.addEventListener('click', () => exportScenarios('csv'));
    }

    const btnExportPdf = $('#btn-export-pdf');
    if (btnExportPdf) {
      btnExportPdf.addEventListener('click', () => exportScenarios('pdf'));
    }

    const btnExportWord = $('#btn-export-word');
    if (btnExportWord) {
      btnExportWord.addEventListener('click', () => exportScenarios('word'));
    }

    const btnClearStorage = $('#btn-clear-storage');
    if (btnClearStorage) {
      btnClearStorage.addEventListener('click', () => {
        state.scenarios = [];
        state.pinnedScenarioIds = [];
        persistScenarios();
        rebuildScenariosTable();
        rebuildPinnedComparison();
        updateScenarioBriefingCurrent();
        showToast('All saved scenarios cleared from this browser.', 'warning');
      });
    }

    const livesSlider = $('#cfg-lives');
    const livesDisplay = $('#cfg-lives-display');
    if (livesSlider && livesDisplay) {
      const updateLivesDisplay = () => {
        livesDisplay.textContent = livesSlider.value;
      };
      livesSlider.addEventListener('input', updateLivesDisplay);
      updateLivesDisplay();
    }
  }

  /* =========================================================
     Initialisation
     ========================================================= */
  function init() {
    generateStandardNormalDraws();
    loadScenarios();
    initTabs();
    attachEventHandlers();
    updateAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
