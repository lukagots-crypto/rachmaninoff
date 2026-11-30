const E = require(__dirname + '/../engine.js');
const D = require(__dirname + '/../data.js');
const ex = {}; for (const x of require(process.argv[2] || __dirname + '/raw/ex.json').value) ex[x.SpatialDim+x.Dim1+x.Dim2] = x.NumericValue;
let errs = {0:[],65:[],85:[]};
for (const c of D) for (const [sx, code] of [['m','SEX_MLE'],['f','SEX_FMLE']]) for (const [age, g] of [[0,'AGEGROUP_YEARS00-01'],[65,'AGEGROUP_YEARS65-69'],[85,'AGEGROUP_YEARS85PLUS']]) {
  const r = E.project({country:c, sex:sx, age, improvement:'none'}, {average:true});
  const w = ex[c.iso+code+g]; if (w==null) continue;
  errs[age].push([r.remaining - w, c.iso+sx, r.remaining.toFixed(2), w]);
}
for (const a in errs) { const e = errs[a]; e.sort((x,y)=>Math.abs(y[0])-Math.abs(x[0]));
  const mae = e.reduce((s,x)=>s+Math.abs(x[0]),0)/e.length;
  console.log(`e${a}: n=${e.length} mean abs err=${mae.toFixed(3)}y worst:`, e.slice(0,3).map(x=>x[1]+' '+x[2]+' vs '+x[3]).join('; ')); }
