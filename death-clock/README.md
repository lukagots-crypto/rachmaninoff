# Death Clock

A questionnaire game (about 50 questions, one at a time, adapting to earlier answers, including validated stress and mood screens: PSS-4 and PHQ-2) that counts down to your statistically expected date of death. A live estimate in the corner moves with every answer.
Open `index.html` in a browser (no build step, no server; everything runs locally).

## How the estimate is made

1. **Baseline** – WHO Global Health Estimates 2023 life tables (age-specific death rates, 185 countries, by sex),
   interpolated to single years of age and extended past 85 with a Kannisto curve fitted to WHO's life expectancy at 85.
   The rebuilt tables match WHO's published life expectancy at 0, 65 and 85 within ~0.1 year on average.
2. **Future progress** – optional cohort projection with death rates falling 1%/yr (moderate) or 1.8%/yr (optimistic).
3. **Personal risk** – published all-cause hazard ratios for 30 factors (smoking, second-hand smoke, BMI or waist-to-height, activity,
   strength training, walking pace, sitting, alcohol and binge drinking, diet, coffee, sleep, sleep apnea, cholesterol,
   self-rated health, anxiety, seat belts and motorcycles, education,
   sleep, resting heart rate, perceived stress, low mood, optimism, sense of purpose, working hours, social ties,
   relationship, income, parental longevity, blood pressure, diabetes, chronic conditions), normalised by WHO national prevalence so an average person gets the national table, attenuated with age,
   and combined with overlap correction. Sources are listed in the app.

## Files

- `index.html` – the app
- `death-clock.html` – the same app in one self-contained file, for sending to people
- `engine.js` – actuarial engine (works in the browser and in Node)
- `data.js` – generated WHO data
- `tools/build_data.py` – regenerates `data.js` from WHO GHO API downloads (`LIFE_0000000029`, `LIFE_0000000035`,
  `M_Est_tob_curr`, `NCD_BMI_30A`, `NCD_PAA`, `BP_04`, `NCD_DIABETES_PREVALENCE_AGESTD`, `DIMENSION/COUNTRY/DimensionValues`
  from `https://ghoapi.azureedge.net/api/`)
- `tools/validate-baseline.js <ex.json>` – compares rebuilt life expectancy with WHO's
- `tools/validate-risk.js` – checks risk-factor effects against the published studies

This is a statistical estimate, not medical advice.
