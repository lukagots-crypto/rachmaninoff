/*
 * Death Clock — actuarial engine.
 *
 * 1. Baseline mortality: WHO Global Health Estimates 2023 life tables
 *    (age-specific death rates nMx for 19 age groups, per country and sex).
 *    Rates are interpolated to single years of age (log-linear between group
 *    mid-points) and extended past 85 with a Kannisto (logistic) curve fitted
 *    so that it reproduces the WHO open-interval 85+ rate exactly.
 * 2. Future mortality improvement (cohort projection): rates fall by an annual
 *    percentage each calendar year after 2023, tapering at the oldest ages.
 * 3. Personal risk factors: published all-cause-mortality hazard ratios.
 *    Each factor's ratio is divided by the population-average ratio for that
 *    factor (using WHO national prevalence where available), so a person with
 *    average risk gets the national table unchanged. Relative risks attenuate
 *    with age, and lifestyle factors are shrunk to correct for mutual overlap
 *    (calibrated against Li et al., Circulation 2018).
 */
(function (root) {
  'use strict';

  const BASE_YEAR = 2023; // year of the WHO life table
  const MAX_AGE = 125;

  // ---------- baseline life table ----------
  const GROUP_MID = [0.5, 3, 7.5, 12.5, 17.5, 22.5, 27.5, 32.5, 37.5, 42.5, 47.5, 52.5, 57.5, 62.5, 67.5, 72.5, 77.5, 82.5];

  function kannisto(a, b, x) { const z = a * Math.exp(b * (x - 80)); return z / (1 + z); }

  // life expectancy at 85 implied by a Kannisto tail, integrated monthly
  function tailE85(a, b) {
    let S = 1, e = 0; const h = 1 / 12;
    for (let x = 85; x < 135; x += h) {
      const mu = kannisto(a, b, x + h / 2);
      const s2 = S * Math.exp(-mu * h);
      e += (S + s2) / 2 * h; S = s2;
    }
    return e;
  }

  // Build single-year death rates mu[0..MAX_AGE] (central rate for age x..x+1)
  function buildBaseline(mx, e85) {
    const lm = mx.map(Math.log);
    const mu = new Float64Array(MAX_AGE + 1);
    mu[0] = mx[0];
    for (let x = 1; x <= 4; x++) mu[x] = mx[1];
    // log-linear interpolation of 5-year groups at single-year midpoints, ages 5..84
    for (let x = 5; x < 85; x++) {
      const t = x + 0.5;
      let i = 2;
      while (i < GROUP_MID.length - 2 && t > GROUP_MID[i + 1]) i++;
      const w = (t - GROUP_MID[i]) / (GROUP_MID[i + 1] - GROUP_MID[i]);
      mu[x] = Math.exp(lm[i] + Math.max(-0.5, Math.min(1.5, w)) * (lm[i + 1] - lm[i]));
    }
    // Rescale each 5-year group so its average equals the WHO group rate
    for (let g = 2; g < 18; g++) {
      const a0 = 5 * (g - 1);
      let s = 0; for (let x = a0; x < a0 + 5; x++) s += mu[x];
      const f = mx[g] / (s / 5);
      for (let x = a0; x < a0 + 5; x++) mu[x] *= f;
    }
    // Kannisto tail: pass through m(80-84) at 82.5 and reproduce WHO life expectancy at 85
    const m80 = mx[17], target = e85 || 1 / mx[18];
    let lo = 0.03, hi = 0.25, a = 0, b = 0.1;
    for (let it = 0; it < 60; it++) {
      b = (lo + hi) / 2;
      a = (m80 / (1 - m80)) / Math.exp(b * 2.5);
      if (tailE85(a, b) > target) lo = b; else hi = b;
    }
    for (let x = 85; x <= MAX_AGE; x++) mu[x] = kannisto(a, b, x + 0.5);
    return mu;
  }

  function geoMeanArr(p, q) { return p.map((v, i) => Math.sqrt(v * q[i])); }

  function countryBaseline(country, sex) {
    const key = country.iso + sex;
    if (!countryBaseline.cache[key]) {
      const mx = sex === 'm' ? country.m : sex === 'f' ? country.f : geoMeanArr(country.m, country.f);
      const e85 = sex === 'm' ? country.e85[0] : sex === 'f' ? country.e85[1] : (country.e85[0] + country.e85[1]) / 2;
      countryBaseline.cache[key] = buildBaseline(mx, e85);
    }
    return countryBaseline.cache[key];
  }
  countryBaseline.cache = {};

  // ---------- mortality improvement ----------
  const IMPROVEMENT = { none: 0, moderate: 0.01, optimistic: 0.018 };
  function improvementRate(scenario, age) {
    const r = IMPROVEMENT[scenario] || 0;
    if (age < 85) return r;
    if (age > 105) return r * 0.3;
    return r * (1 - 0.7 * (age - 85) / 20);
  }

  // ---------- risk factors ----------
  // age attenuation of relative risks: full effect to 60, ~65% at 80, 50% at 100
  function attenuation(age) { return age <= 60 ? 1 : Math.max(0.5, 1 - 0.5 * (age - 60) / 40); }
  const pw = (hr, w) => Math.pow(hr, w);
  const mix = (pairs, w) => pairs.reduce((s, [p, hr]) => s + p * pw(hr, w), 0);
  function lerpTable(tab, v) {
    if (v <= tab[0][0]) return tab[0][1];
    for (let i = 1; i < tab.length; i++) if (v <= tab[i][0]) {
      const [x0, y0] = tab[i - 1], [x1, y1] = tab[i];
      return y0 + (y1 - y0) * (v - x0) / (x1 - x0);
    }
    return tab[tab.length - 1][1];
  }
  // smooth age-prevalence ramp (logistic)
  const ramp = (age, mid, scale, max) => max / (1 + Math.exp(-(age - mid) / scale));
  // approximate share of all deaths due to road injuries, by age (GBD: ~20-25% at 20, ~3% at 55, ~1% at 80)
  const roadShare = (age) => 0.01 + 0.3 * Math.exp(-Math.max(0, age - 15) / 15);

  const SMOKE_CURRENT_HR = { light: 2.0, moderate: 2.6, heavy: 3.2 }; // Jha 2013 NEJM; Pirie 2013 Lancet
  const BMI_CURVE = [[15, 1.70], [16.75, 1.51], [19.25, 1.13], [21.25, 1.0], [23.75, 1.0], [26.25, 1.07], [28.75, 1.20], [32.5, 1.45], [37.5, 1.94], [45, 2.76], [55, 3.4]]; // Global BMI Mortality Collaboration, Lancet 2016
  const MET_CURVE = [[0, 1.0], [3.75, 0.80], [11.25, 0.69], [18.75, 0.63], [31, 0.61], [57, 0.61], [100, 0.66]]; // Arem 2015 JAMA IM

  // Each factor: kind ('life' = lifestyle/social, shrunk for overlap; 'dis' = diagnosed disease),
  // hr(input, age, ctx) individual ratio, pop(age, ctx, w) population-mean ratio^w.
  const FACTORS = [
    {
      id: 'smoking', label: 'Smoking', kind: 'life',
      hr(p, age) {
        if (p.smoking === 'never') return 1;
        if (p.smoking === 'vape') return 1.15;
        const cur = SMOKE_CURRENT_HR[p.cigs] || SMOKE_CURRENT_HR.moderate;
        if (p.smoking === 'current') return cur;
        // former smoker: excess risk decays with years since quitting, floor rises with age at quitting
        const t = (p.quitYears || 0) + (age - p.age);
        const quitAge = p.age - (p.quitYears || 0);
        const floor = Math.max(0.02, Math.min(0.35, (quitAge - 30) / 90));
        return 1 + (cur - 1) * (floor + (1 - floor) * Math.exp(-t / 4));
      },
      pop(age, c, w) { const pc = c.smk, pf = Math.min(0.3, 0.6 * pc); return mix([[1 - pc - pf, 1], [pf, 1.3], [pc, 2.6]], w); }
    },
    {
      id: 'bmi', label: 'Body composition', kind: 'life',
      hr(p) {
        // With a waist measurement, waist-to-height ratio replaces BMI (BMI can't tell muscle from fat):
        // Pischon 2008 NEJM (waist predicts death within every BMI band); Ashwell 2012 Obes Rev; Carmienke 2013 EJCN
        if (p.whtr != null) {
          const w = lerpTable([[0.4, 1.0], [0.5, 1.0], [0.55, 1.1], [0.6, 1.25], [0.7, 1.6], [0.8, 2.2]], p.whtr);
          return w * (p.bmi >= 35 ? Math.pow(lerpTable(BMI_CURVE, p.bmi), 0.3) : 1);
        }
        return lerpTable(BMI_CURVE, p.bmi);
      },
      pop(age, c, w) { const ob = c.obe, ow = 0.32, uw = 0.03; return mix([[uw, 1.51], [1 - ob - ow - uw, 1.03], [ow, 1.12], [ob, 1.72]], w); }
    },
    {
      id: 'activity', label: 'Physical activity', kind: 'life',
      hr(p) { return lerpTable(MET_CURVE, (p.modMin * 4 + p.vigMin * 8) / 60); },
      pop(age, c, w) { const ins = c.ina; return mix([[ins * 0.4, 1.0], [ins * 0.6, 0.82], [1 - ins, 0.66]], w); }
    },
    {
      id: 'sitting', label: 'Sitting time', kind: 'life',
      hr(p) { // Ekelund 2016 Lancet: risk of sitting is largely offset by high activity
        const base = { lt4: 1.0, '4to6': 1.03, '6to8': 1.08, gt8: 1.18 }[p.sitting] || 1.05;
        const met = (p.modMin * 4 + p.vigMin * 8) / 60;
        return 1 + (base - 1) * Math.max(0, 1 - met / 35);
      },
      pop(age, c, w) { return mix([[0.3, 1.0], [0.3, 1.02], [0.25, 1.05], [0.15, 1.12]], w); }
    },
    {
      id: 'alcohol', label: 'Alcohol', kind: 'life',
      hr(p) { // Wood 2018 Lancet; Zhao 2023 JAMA Netw Open (no protective effect vs lifetime abstainers)
        if (p.alcohol === 'never') return 1.0;
        if (p.alcohol === 'former') return 1.2;
        const d = p.drinks;
        // binge drinking adds risk at the same weekly total (Holahan et al. 2014; Plunk et al. 2014)
        const binge = { never: 1.0, lt_monthly: 1.03, monthly: 1.08, weekly: 1.2 }[p.binge] || 1;
        return lerpTable([[0, 1.0], [7, 1.0], [14, 1.05], [21, 1.15], [35, 1.42], [56, 1.8], [90, 2.3]], d) * binge;
      },
      pop(age, c, w) { return mix([[0.35, 1.0], [0.08, 1.2], [0.35, 1.03], [0.12, 1.13], [0.07, 1.38], [0.03, 1.9]], w); }
    },
    {
      id: 'diet', label: 'Diet quality', kind: 'life',
      hr(p) {
        const fv = { '0-1': 1.08, '2': 1.0, '3-4': 0.93, '5+': 0.87 }[p.fruitveg] || 1;   // Wang 2021 Circulation
        const pm = { rare: 1.0, weekly: 1.03, often: 1.07, daily: 1.12 }[p.procMeat] || 1; // Zhong 2020 JAMA IM
        const sb = { rare: 1.0, weekly: 1.03, daily: 1.08, multi: 1.21 }[p.sugary] || 1;   // Malik 2019 Circulation
        const nu = { none: 1.0, some: 0.93, daily: 0.80 }[p.nuts] || 1;                    // Aune 2016 BMC Med
        const wg = { rare: 1.05, some: 1.0, daily: 0.9 }[p.wholegrain] || 1;               // Aune 2016 BMJ: 90 g/day RR 0.83
        const fi = { rare: 1.03, weekly: 0.97, often: 0.95 }[p.fish] || 1;                 // Zhang 2020 BMJ (NIH-AARP); Zheng 2012
        const ff = { rare: 0.97, weekly: 1.0, often: 1.06, daily: 1.12 }[p.fastfood] || 1; // Lane 2024 BMJ umbrella review of ultra-processed food
        return fv * pm * sb * nu * wg * fi * ff;
      },
      pop(age, c, w) { return pw(0.98 * 1.05 * 1.04 * 0.97 * 1.01 * 1.0 * 1.02, w); }
    },
    {
      id: 'sleep', label: 'Sleep', kind: 'life',
      hr(p) { return { lt5: 1.15, '5to6': 1.08, '7to8': 1.0, '9': 1.14, gt10: 1.35 }[p.sleep] || 1; }, // Cappuccio 2010 Sleep; Liu 2017
      pop(age, c, w) { return mix([[0.08, 1.15], [0.25, 1.08], [0.55, 1.0], [0.09, 1.14], [0.03, 1.35]], w); }
    },
    {
      id: 'heartrate', label: 'Resting heart rate', kind: 'life',
      hr(p) { return { lt60: 0.93, '60to69': 1.0, '70to79': 1.09, '80to89': 1.2, gt90: 1.42, unknown: null }[p.rhr]; }, // Aune 2017 NMCD
      pop(age, c, w) { return mix([[0.2, 0.93], [0.35, 1.0], [0.27, 1.09], [0.13, 1.2], [0.05, 1.42]], w); }
    },
    {
      id: 'social', label: 'Social connection', kind: 'life',
      hr(p) { return { strong: 0.92, average: 1.0, isolated: 1.29 }[p.social] || 1; }, // Holt-Lunstad 2010/2015
      pop(age, c, w) { return mix([[0.35, 0.92], [0.5, 1.0], [0.15, 1.29]], w); }
    },
    {
      id: 'partner', label: 'Relationship status', kind: 'life',
      hr(p) { // Wang 2020 meta-analysis; stronger effect in men
        const m = p.sex === 'm' ? 1.0 : 0.7;
        const hr = { partnered: 1.0, never: 1.28, divorced: 1.22, widowed: 1.14 }[p.partner];
        if (hr == null) return null; // not asked (e.g. under 30) -> population average
        return 1 + (hr - 1) * m;
      },
      pop(age, c, w) { return mix([[0.58, 1.0], [0.2, 1.2], [0.14, 1.16], [0.08, 1.1]], w); }
    },
    {
      id: 'income', label: 'Income (within your country)', kind: 'life',
      hr(p) { return { q1: 1.6, q2: 1.25, q3: 1.0, q4: 0.86, q5: 0.72 }[p.income] || null; }, // Chetty 2016 JAMA
      pop(age, c, w) { return mix([[0.2, 1.6], [0.2, 1.25], [0.2, 1.0], [0.2, 0.86], [0.2, 0.72]], w); }
    },
    {
      id: 'parents', label: 'Parental longevity', kind: 'life',
      hr(p) { // Pilling 2016 JACC: ~17% lower mortality per decade of parental survival past 70
        // 'alive' = alive and healthy (younger players), 'ill' = heart disease, stroke or cancer before 65 (family history of
        // premature CVD: ~1.5x CVD risk, modest all-cause effect), '70plus' = died aged 70+ (younger players' wording)
        // a parent alive and well says more the older they are (parent assumed ~28 years older than you)
        const pa = p.age + 28, good = pa >= 90 ? 0.86 : pa >= 80 ? 0.92 : pa >= 70 ? 0.95 : 0.97;
        const v = { lt70: 1.12, '70s': 1.03, '80s': 0.95, '90plus': 0.86, alive: 0.98, ill: 1.1, '70plus': 1.0, unknown: 1.0,
          a_good: good, a_common: 1.02, a_poor: 1.06, a_cvd: 1.15, a_cancer: 1.04,
          d_lt60: 1.18, d_60s: 1.1, d_70s: 1.03, d_80s: 0.95, d_90: 0.86, accident: 1.0 };
        // grandparents reaching 90+ (weaker heritability than parents; about half the parental effect)
        const g = { none: 1.02, one: 0.96, two: 0.92 }[p.grand] || 1;
        // brother or sister with premature heart attack or stroke (family history of premature CVD)
        const sib = { yes: 1.12, no: 0.99 }[p.siblings] || 1;
        return (v[p.mother] || 1) * (v[p.father] || 1) * g * sib;
      },
      pop(age, c, w) { return 1; }
    },
    {
      id: 'smoke2', label: 'Second-hand smoke', kind: 'life',
      hr(p) { if (p.smoking === 'current' || !p.secondhand) return null; return { never: 1.0, some: 1.05, daily: 1.14 }[p.secondhand]; }, // Lv 2015 Int J Cardiol meta
      pop(age, c, w) { return mix([[0.75, 1.0], [0.15, 1.05], [0.1, 1.14]], w); }
    },
    {
      id: 'strength', label: 'Strength training', kind: 'life',
      hr(p) { return { none: 1.0, once: 0.92, twice: 0.86 }[p.strength] ?? null; }, // Momma 2022 BJSM: 10-17% lower; Stamatakis 2018 AJE
      pop(age, c, w) { return mix([[0.65, 1.0], [0.15, 0.92], [0.2, 0.86]], w); }
    },
    {
      id: 'pace', label: 'Walking pace', kind: 'life',
      hr(p) { return { slow: 1.35, average: 1.0, brisk: 0.86 }[p.pace] ?? null; }, // Stamatakis 2018 BJSM; Yates 2017 Eur Heart J (UK Biobank)
      pop(age, c, w) { return mix([[0.1, 1.35], [0.5, 1.0], [0.4, 0.86]], w); }
    },
    {
      id: 'apnea', label: 'Breathing during sleep', kind: 'life',
      hr(p) { return { no: 1.0, snore: 1.05, treated: 1.05, suspected: 1.4 }[p.apnea] ?? null; }, // Young 2008 Sleep; Punjabi 2009 PLoS Med
      pop(age, c, w) { return mix([[0.7, 1.0], [0.15, 1.05], [0.05, 1.05], [0.1, 1.4]], w); }
    },
    {
      id: 'coffee', label: 'Coffee', kind: 'life',
      hr(p) { return { none: 1.0, few: 0.92, mid: 0.86, lots: 0.9 }[p.coffee] ?? null; }, // Poole 2017 BMJ umbrella review: 3-4 cups RR 0.83
      pop(age, c, w) { return mix([[0.3, 1.0], [0.35, 0.92], [0.25, 0.86], [0.1, 0.9]], w); }
    },
    {
      id: 'chol', label: 'Cholesterol', kind: 'life',
      hr(p) { return { normal: 1.0, treated: 1.03, high: 1.12 }[p.chol] ?? null; }, // Prospective Studies Collaboration 2007 Lancet; CTT 2010 Lancet (statins)
      pop(age, c, w) { return mix([[0.6, 1.0], [0.15, 1.03], [0.25, 1.12]], w); }
    },
    {
      id: 'selfrated', label: 'Self-rated health', kind: 'life',
      hr(p) { return { excellent: 0.88, vgood: 0.94, good: 1.0, fair: 1.2, poor: 1.5 }[p.selfrated] ?? null; }, // DeSalvo 2006 J Gen Intern Med
      pop(age, c, w) { return mix([[0.2, 0.88], [0.3, 0.94], [0.3, 1.0], [0.15, 1.2], [0.05, 1.5]], w); }
    },
    {
      id: 'road', label: 'Road safety', kind: 'life',
      hr(p, age) { // NHTSA: seat belts cut front-seat deaths ~45%; motorcyclists ~28x deaths per mile. Scaled by the share of deaths
        if (!p.seatbelt && !p.moto) return null;  // from road injuries at each age (large when young, small when old)
        const rb = { always: 1, mostly: 1.3, rarely: 1.8 }[p.seatbelt] || 1.1, rm = { never: 1, sometimes: 2, often: 5 }[p.moto] || 1.05;
        return 1 + roadShare(age) * (rb * rm - 1);
      },
      pop(age, c, w) { return pw(1 + roadShare(age) * 0.12, w); }
    },
    {
      id: 'education', label: 'Education', kind: 'life',
      hr(p) { const y = { lths: 10, hs: 12, some: 14, ba: 16, grad: 18 }[p.education]; return y == null ? null : Math.pow(0.981, y - 13); }, // Balaj 2024 Lancet Public Health: 1.9% lower per year
      pop(age, c, w) { return 1; }
    },
    {
      id: 'anxiety', label: 'Anxiety', kind: 'life',
      hr(p) { if (p.gad == null) return null; return lerpTable([[0, 1.0], [2, 1.03], [3, 1.08], [6, 1.2]], p.gad); }, // GAD-2 (Kroenke 2007); Walker 2015 JAMA Psychiatry; Meier 2016 JAMA Psychiatry
      pop(age, c, w) { return mix([[0.6, 1.0], [0.2, 1.03], [0.12, 1.08], [0.08, 1.16]], w); }
    },
    // ---- stress and mind ----
    {
      id: 'stress', label: 'Stress', kind: 'life',
      hr(p) { // PSS-4 score 0-16 (Cohen 1983). Nielsen 2008 Am J Epidemiol: high vs low perceived stress HR ~1.3; Russ 2012 BMJ dose-response
        if (p.pss == null) return null;
        return lerpTable([[0, 0.96], [4, 1.0], [8, 1.08], [12, 1.2], [16, 1.36]], p.pss);
      },
      pop(age, c, w) { return mix([[0.3, 0.98], [0.35, 1.04], [0.25, 1.13], [0.1, 1.27]], w); }
    },
    {
      id: 'mood', label: 'Low mood', kind: 'life',
      hr(p) { // PHQ-2 score 0-6 (Kroenke 2003). Cuijpers 2014 Am J Psychiatry: depression RR 1.52; Russ 2012 BMJ
        if (p.phq == null) return null;
        return lerpTable([[0, 1.0], [1, 1.03], [2, 1.1], [3, 1.25], [4, 1.35], [6, 1.52]], p.phq);
      },
      pop(age, c, w) { return mix([[0.55, 1.0], [0.18, 1.03], [0.12, 1.1], [0.08, 1.25], [0.07, 1.42]], w); }
    },
    {
      id: 'optimism', label: 'Outlook', kind: 'life',
      hr(p) { return { sd: 1.12, d: 1.06, n: 1.0, a: 0.95, sa: 0.88 }[p.optimism] ?? null; }, // Rozanski 2019 JAMA Netw Open: optimism RR 0.86
      pop(age, c, w) { return mix([[0.05, 1.12], [0.12, 1.06], [0.28, 1.0], [0.4, 0.95], [0.15, 0.88]], w); }
    },
    {
      id: 'purpose', label: 'Sense of purpose', kind: 'life',
      hr(p) { return { sd: 1.25, d: 1.12, n: 1.03, a: 0.95, sa: 0.88 }[p.purpose] ?? null; }, // Cohen 2016 Psychosom Med RR 0.83; Alimujiang 2019 JAMA Netw Open
      pop(age, c, w) { return mix([[0.04, 1.25], [0.1, 1.12], [0.24, 1.03], [0.42, 0.95], [0.2, 0.88]], w); }
    },
    {
      id: 'work', label: 'Working hours', kind: 'life',
      hr(p) { return { lt35: 1.0, '35to40': 1.0, '41to54': 1.02, gt55: 1.09, none: null }[p.workHours] ?? null; }, // Kivimaki 2015 Lancet; Pega 2021 WHO/ILO Environ Int
      pop(age, c, w) { return mix([[0.25, 1.0], [0.45, 1.0], [0.2, 1.02], [0.1, 1.09]], w); }
    },
    {
      // Diagnosed-disease factors: your answer describes today. If you are free of a disease now you still
      // face the normal chance of developing it later, so future risk = 1 + P(new case by that age) x (HR - 1).
      id: 'bp', label: 'Blood pressure', kind: 'dis',
      own: { lt120: 1.0, '120s': 1.05, '130s': 1.14, '140s': 1.4, gt160: 1.9, treated: 1.18 }, // Lewington 2002 Lancet
      items(age, c) { return [['htn', Math.min(0.85, c.hbp * ramp(age, 50, 9, 2.0)), 1.42]]; },
      has(p) { return ['140s', 'gt160', 'treated'].includes(p.bp) ? ['htn'] : []; },
      known(p) { return p.bp && p.bp !== 'unknown'; },
      base: 1.07
    },
    {
      id: 'diabetes', label: 'Diabetes', kind: 'dis',
      own: { none: 1.0, pre: 1.13, t2good: 1.6, t2fair: 2.1, t2poor: 2.9, t1: 3.2 }, // ERFC 2011 NEJM; Tancredi 2015 NEJM
      items(age, c) { return [['dm', Math.min(0.4, c.dia * ramp(age, 52, 8, 2.3)), 2.0]]; },
      has(p) { return ['t2good', 't2fair', 't2poor', 't1'].includes(p.diabetes) ? ['dm'] : []; },
      known(p) { return !!p.diabetes; },
      base: 1.02
    },
    {
      id: 'conditions', label: 'Diagnosed conditions', kind: 'dis',
      HR: { chd: 2.0, stroke: 2.1, hf: 3.2, copd: 2.0, ckd: 1.7, cancer: 1.15, afib: 1.5 }, // ERFC 2015 JAMA & meta-analyses
      items(age, c) {
        return [['chd', ramp(age, 72, 8, 0.25), 2.0], ['stroke', ramp(age, 75, 8, 0.12), 2.1], ['hf', ramp(age, 80, 7, 0.12), 3.2],
          ['copd', ramp(age, 62, 10, 0.12) * (0.6 + 1.5 * c.smk), 2.0], ['ckd', ramp(age, 70, 10, 0.25), 1.7], ['cancer', ramp(age, 70, 10, 0.2), 1.15], ['afib', ramp(age, 75, 8, 0.15), 1.5]];
      },
      has(p) { return p.conditions || []; },
      known(p) { return true; },
      base: 1
    }
  ];

  // generic evaluation for disease factors
  function disOwn(f, p) { return f.HR ? (p.conditions || []).reduce((s, k) => s * (f.HR[k] || 1), 1) : (f.own[p[f.id]] || 1); }
  function disPop(f, age, c, w) {
    const items = f.items(age, c);
    if (f.id === 'conditions') return items.reduce((s, [, pr, hr]) => s * (1 - pr + pr * pw(hr, w)), 1);
    const [, pr, hr] = items[0];
    return (1 - pr) * pw(f.base, w) + pr * pw(hr, w);
  }
  function disPerson(f, p, age, c, w) {
    const has = new Set(f.has(p));
    let v = pw(disOwn(f, p), w);
    const now = f.items(p.age, c), later = f.items(age, c);
    later.forEach(([k, pr, hr], i) => {
      if (has.has(k)) return;
      const p0 = now[i][1];
      const inc = Math.max(0, (pr - p0) / (1 - p0)); // chance of a new diagnosis between now and `age`
      const ownHr = f.HR ? 1 : disOwn(f, p);
      v *= ((1 - inc) * pw(ownHr, w) + inc * pw(Math.max(hr, ownHr), w)) / pw(ownHr, w);
    });
    return v;
  }
  FACTORS.forEach((f) => {
    if (f.kind !== 'dis') return;
    f.hr = (p) => (f.known(p) ? disOwn(f, p) : null);
    f.pop = (age, c, w) => disPop(f, age, c, w);
    f.person = (p, age, c, w) => disPerson(f, p, age, c, w);
  });

  // Overlap shrinkage of log-ratios (lifestyle factors are correlated and partly confounded)
  const SHRINK = { life: 0.97, dis: 0.95 };
  const JOINT = 0.35;

  function riskContext(country, sex) {
    const pick = (arr) => sex === 'm' ? arr[0] : sex === 'f' ? arr[1] : (arr[0] + arr[1]) / 2;
    return { smk: pick(country.smk), obe: pick(country.obe), ina: pick(country.ina), hbp: pick(country.hbp), dia: pick(country.dia) };
  }

  // multiplier on the baseline hazard at a given age; `skip` = factor ids treated as population-average
  function riskMultiplier(p, ctx, age, skip) {
    const w0 = attenuation(age);
    let logLife = 0, logDis = 0;
    for (const f of FACTORS) {
      if (skip && skip.has(f.id)) continue;
      const w = f.id === 'smoking' ? 1 - (1 - w0) * 0.4 : w0;
      const hr = f.hr(p, age, ctx);
      if (hr == null) continue; // unknown -> population average
      const mine = f.person ? f.person(p, age, ctx, w) : pw(hr, w);
      const rel = Math.log(mine / f.pop(age, ctx, w));
      if (f.kind === 'life') logLife += rel; else logDis += rel;
    }
    // sub-multiplicative joint effect of many lifestyle factors (Li 2018: 5 factors ~ +12-14y, less than the sum)
    const life = SHRINK.life * logLife / (1 + JOINT * Math.abs(logLife));
    const m = Math.exp(life + SHRINK.dis * logDis);
    return Math.max(0.2, Math.min(15, m));
  }

  // ---------- projection ----------
  /*
   * p: { country, sex:'m'|'f'|'x', birth: Date, now: Date, improvement, ...factor inputs }
   * returns survival curve (monthly), mean/median/percentiles, death date, probabilities.
   */
  function project(p, opts) {
    opts = opts || {};
    const country = p.country;
    const mu0 = countryBaseline(country, p.sex);
    const ctx = riskContext(country, p.sex);
    const now = p.now || new Date();
    const age0 = p.age;
    const year0 = now.getFullYear() + (now - new Date(now.getFullYear(), 0, 1)) / 3.15576e10;
    const h = 1 / 12;
    const S = [1];
    const haz = [];
    let s = 1, e = 0;
    const personal = !opts.average;
    for (let t = 0; age0 + t < MAX_AGE; t += h) {
      const a = age0 + t + h / 2;
      // mu0[x] is the central rate of age x..x+1, i.e. located at x + 0.5
      const ac = Math.min(MAX_AGE - 1.001, a - 0.5);
      const ai = Math.floor(ac), fr = ac - ai;
      let mu = a < 1 ? mu0[0] : a < 5 ? mu0[1] :
        Math.exp(Math.log(mu0[ai]) * (1 - fr) + Math.log(mu0[ai + 1]) * fr); // smooth within year
      const yrs = year0 + t + h / 2 - BASE_YEAR;
      mu *= Math.exp(-improvementRate(p.improvement, a) * yrs);
      if (personal) mu *= riskMultiplier(p, ctx, a, opts.skip);
      mu = Math.min(mu, 3);
      haz.push(mu);
      const s2 = s * Math.exp(-mu * h);
      e += (s + s2) / 2 * h;
      s = s2; S.push(s);
      if (s < 1e-7) break;
    }
    const q = (pr) => { // remaining years at which survival falls to pr
      for (let i = 1; i < S.length; i++) if (S[i] <= pr) {
        return (i - 1 + (S[i - 1] - pr) / (S[i - 1] - S[i])) * h;
      }
      return (S.length - 1) * h;
    };
    const surviveTo = (age) => { const t = (age - age0) / h; if (t <= 0) return 1; const i = Math.floor(t); if (i + 1 >= S.length) return 0; return S[i] + (S[i + 1] - S[i]) * (t - i); };
    return {
      S, h, age0, remaining: e, expectedAge: age0 + e,
      median: q(0.5), p10: q(0.9), p25: q(0.75), p75: q(0.25), p90: q(0.1), p99: q(0.01),
      surviveTo, mortality1y: 1 - surviveTo(age0 + 1),
      hazardNow: haz[0] * 1, multiplierNow: riskMultiplier(p, ctx, age0 + 0.5)
    };
  }

  // contribution of each factor = LE(all) - LE(this factor set to population average)
  function contributions(p, full) {
    const base = full || project(p);
    return FACTORS.map(f => {
      const r = project(p, { skip: new Set([f.id]) });
      return { id: f.id, label: f.label, years: base.remaining - r.remaining };
    });
  }

  const api = { project, contributions, buildBaseline, countryBaseline, riskMultiplier, riskContext, FACTORS, BASE_YEAR };
  if (typeof module !== 'undefined') module.exports = api; else root.DeathEngine = api;
})(this);
