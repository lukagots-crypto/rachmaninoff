const E=require(__dirname + '/../engine.js'),D=require(__dirname + '/../data.js');
const US=D.find(c=>c.iso=='USA');
const ALL=E.FACTORS.map(f=>f.id);
const base={country:US, improvement:'none', smoking:'never', cigs:'moderate', bmi:23, modMin:150, vigMin:0, sitting:'4to6', alcohol:'current', drinks:3, fruitveg:'3-4', procMeat:'weekly', sugary:'weekly', nuts:'some', sleep:'7to8', rhr:'unknown', social:'average', partner:'partnered', income:'unknown', mother:'unknown', father:'unknown', bp:'unknown', diabetes:'none', conditions:[]};
const LE=(o,only)=>E.project({...base,...o},{skip:new Set(ALL.filter(x=>!only.includes(x)))}).remaining;
const d=(a,b)=>(a-b).toFixed(1);
for (const sex of ['m','f']) {
  console.log('== sex',sex);
  const s30n=LE({sex,age:30},['smoking']), s30c=LE({sex,age:30,smoking:'current'},['smoking']);
  console.log('Smoker vs never at 30 (Jha: ~10y):', d(s30n,s30c));
  for (const qa of [35,40,50,60]) { const c=LE({sex,age:qa,smoking:'current'},['smoking']), q=LE({sex,age:qa,smoking:'former',quitYears:0},['smoking']), n=LE({sex,age:qa},['smoking']); console.log(` quit at ${qa}: gain ${d(q,c)} (of ${d(n,c)})  [Jha: 35-44 ~9, 45-54 ~6, 55-64 ~4]`); }
  const L=['smoking','bmi','activity','alcohol','diet'];
  const good=LE({sex,age:50,smoking:'never',bmi:22,modMin:240,alcohol:'current',drinks:5,fruitveg:'5+',procMeat:'rare',sugary:'rare',nuts:'daily'},L);
  const bad=LE({sex,age:50,smoking:'current',bmi:30,modMin:0,alcohol:'current',drinks:16,fruitveg:'0-1',procMeat:'daily',sugary:'daily',nuts:'none'},L);
  const avg=LE({sex,age:50},[]);
  console.log(`Li 2018 at 50: all-5 ${good.toFixed(1)} none ${bad.toFixed(1)} avg ${avg.toFixed(1)} gap ${d(good,bad)} [Li: F 43.1 vs 29.0 gap 14.0; M 37.6 vs 25.5 gap 12.2]`);
  console.log('BMI 42 vs 23 at 40 (Kitahara: 6.5-8.9):', d(LE({sex,age:40},['bmi']),LE({sex,age:40,bmi:42},['bmi'])), ' BMI 52:', d(LE({sex,age:40},['bmi']),LE({sex,age:40,bmi:52},['bmi'])));
  console.log('Diabetes(t2 fair) at 50 (ERFC ~6y):', d(LE({sex,age:50},['diabetes']),LE({sex,age:50,diabetes:'t2fair'},['diabetes'])));
  console.log('Income q5 vs q1 at 40 (Chetty Q5-Q1 ~ M 8, F 6):', d(LE({sex,age:40,income:'q5'},['income']),LE({sex,age:40,income:'q1'},['income'])));
  console.log('Inactive vs 150min at 40 (Lee 2012 inactivity ~ -1.3 to -3y; Moore 2012 +3.4y):', d(LE({sex,age:40},['activity']),LE({sex,age:40,modMin:0},['activity'])));
  console.log('Heavy drinker 40/wk vs 5 at 40 (Wood: 4-5y):', d(LE({sex,age:40},['alcohol']),LE({sex,age:40,drinks:40},['alcohol'])));
}
