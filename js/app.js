const FY_LIST = ["2025-26", "2024-25", "2023-24", "2022-23", "2021-22", "2020-21", "2019-20", "2018-19", "2017-18", "2016-17", "2015-16", "2014-15", "2013-14"];
const MONTHS = ["April","May","June","July","August","September","October","November","December","January","February","March"];

function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i=0;i<text.length;i++) {
    const ch=text[i], next=text[i+1];
    if (ch === '"' && quoted && next === '"') { field += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { row.push(field.trim()); field=""; }
    else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && next === '\n') i++;
      row.push(field.trim()); field="";
      if (row.some(v=>v!=="")) rows.push(row);
      row=[];
    } else field += ch;
  }
  if (field.length || row.length) { row.push(field.trim()); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows.shift().map(h=>h.replace(/^\uFEFF/,"").trim());
  return rows.map(values => Object.fromEntries(headers.map((h,i)=>[h, values[i] ?? ""])));
}

function parseDate(value) {
  const [dd,mm,yyyy] = String(value).split("-").map(Number);
  if (!dd || !mm || !yyyy) return null;
  const date = new Date(yyyy,mm-1,dd);
  return Number.isNaN(date.getTime()) ? null : date;
}
function latestEffectiveRate(records, component, date) {
  const target = date instanceof Date ? date : new Date(date);
  const candidates = records
    .filter(r => (r.Component || "").trim().toUpperCase() === component.toUpperCase())
    .map(r => ({...r, _date: parseDate(r.Effective_From)}))
    .filter(r => r._date && r._date <= target)
    .sort((a,b)=>a._date-b._date);
  return candidates.length ? {rate:Number(candidates[candidates.length-1].Rate), effectiveFrom:candidates[candidates.length-1].Effective_From} : null;
}
function latestDA(records, date) {
  const target = date instanceof Date ? date : new Date(date);
  const candidates = records.map(r=>({...r,_date:parseDate(r.Effective_From)}))
    .filter(r=>r._date && r._date<=target).sort((a,b)=>a._date-b._date);
  return candidates.length ? {rate:Number(candidates[candidates.length-1].Rate),effectiveFrom:candidates[candidates.length-1].Effective_From} : null;
}
function roundUpTo10(value) { return Math.ceil(value / 10) * 10; }
function revisedBasic(previousBasic, incrementRate=3) { return roundUpTo10(previousBasic * (1 + incrementRate/100)); }
function calculateHPL(basic, hplDays, year, monthIndex) {
  const daysInMonth = new Date(year, monthIndex+1, 0).getDate();
  return (basic / (2 * daysInMonth)) * hplDays;
}
function calculateSalaryMonth(input, rates, date) {
  const basic = Number(input.Basic || 0);
  const daRate = latestDA(rates.da, date);
  const allowance = name => latestEffectiveRate(rates.allowances, name, date);
  const deduction = name => latestEffectiveRate(rates.deductions, name, date);
  const missing = [];
  if (!daRate) missing.push("DA");
  const da = daRate ? basic * daRate.rate / 100 : null;
  const caRate = allowance("CA");
  const neRate = allowance("NE");
  const epfRate = deduction("EPF");
  const vpfRate = deduction("VPF");
  for (const [name, rate] of [["CA",caRate],["NE",neRate],["EPF",epfRate],["VPF",vpfRate]]) if (!rate) missing.push(name);
  const ca = caRate ? basic * caRate.rate/100 : null;
  const ne = neRate ? basic * neRate.rate/100 : null;
  const baseForPF = da === null ? null : basic + da;
  const epf = epfRate && baseForPF !== null ? baseForPF * epfRate.rate/100 : null;
  const vpf = vpfRate && baseForPF !== null ? baseForPF * vpfRate.rate/100 : null;
  const hpl = calculateHPL(basic, Number(input.HPL_Days||0), date.getFullYear(), date.getMonth());
  return {basic, daRate:daRate?.rate ?? null, da, ca, ne, shift:Number(input.Shift_Allowance||0), epf, vpf, hpl, missing};
}
async function loadCSV(path) {
  try { const response=await fetch(path,{cache:"no-store"}); if(!response.ok) throw new Error(`${response.status} ${response.statusText}`); return parseCSV(await response.text()); }
  catch(error) { console.warn("Could not load",path,error); return []; }
}
function renderRateSummary(da, allowances, deductions) {
  const items = [
    ...da.map(r=>({name:`DA · from ${r.Effective_From}`,value:`${r.Rate}%`})),
    ...allowances.map(r=>({name:`${r.Component} · from ${r.Effective_From}`,value:`${r.Rate}%`})),
    ...deductions.map(r=>({name:`${r.Component} · from ${r.Effective_From}`,value:`${r.Rate}%`}))
  ];
  document.querySelector("#rate-summary").innerHTML = items.length
    ? items.map(x=>`<div class="rate-item"><span>${escapeHTML(x.name)}</span><strong>${escapeHTML(x.value)}</strong></div>`).join("")
    : '<div class="empty">No configuration CSV records found.</div>';
}
function escapeHTML(value) { return String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

async function init() {
  const fySelect=document.querySelector("#fy-select");
  FY_LIST.forEach(fy=>{const option=document.createElement("option");option.value=fy;option.textContent=`FY ${fy}`;fySelect.append(option);});
  fySelect.value="2025-26";
  document.querySelectorAll(".tab").forEach(button=>button.addEventListener("click",()=>{
    document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===button));
    document.querySelectorAll(".panel").forEach(x=>x.classList.toggle("active",x.id===`panel-${button.dataset.tab}`));
  }));
  const [da,allowances,deductions] = await Promise.all([
    loadCSV("data/configuration/da_rate.csv"),
    loadCSV("data/configuration/allowance_rates.csv"),
    loadCSV("data/configuration/deduction_rates.csv")
  ]);
  renderRateSummary(da,allowances,deductions);
  const sampleDate = new Date(2026,0,1);
  const modeRows = await loadCSV("data/configuration/accommodation.csv");
  const mode = modeRows.filter(r=>{const d=parseDate(r.Effective_From);return d&&d<=sampleDate;}).sort((a,b)=>parseDate(a.Effective_From)-parseDate(b.Effective_From)).at(-1);
  if(mode) document.querySelector("#accommodation-mode").textContent=mode.Mode;
  // Salary rows intentionally remain empty until verified monthly input data is supplied.
}
document.addEventListener("DOMContentLoaded",init);
