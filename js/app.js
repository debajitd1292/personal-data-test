const FY_LIST = ["2025-26", "2024-25", "2023-24", "2022-23", "2021-22", "2020-21", "2019-20", "2018-19", "2017-18", "2016-17", "2015-16", "2014-15", "2013-14"];
const API_BASE = "https://personal-data-api.debajit-das.workers.dev";

function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i=0;i<text.length;i++) {
    const ch=text[i], next=text[i+1];
    if (ch === '"' && quoted && next === '"') { field += '"'; i++; }
    else if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { row.push(field); field=""; }
    else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && next === '\n') i++;
      row.push(field); field="";
      if (row.some(v=>v!=="")) rows.push(row);
      row=[];
    } else field += ch;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows.shift().map(h=>h.replace(/^\uFEFF/,"").trim());
  return rows.map(values => Object.fromEntries(headers.map((h,i)=>[h, (values[i] ?? "").trim()])));
}
function parseDate(value) {
  const [dd,mm,yyyy] = String(value).split("-").map(Number);
  if (!dd || !mm || !yyyy) return null;
  const date = new Date(yyyy,mm-1,dd);
  return Number.isNaN(date.getTime()) ? null : date;
}
function latestEffectiveRate(records, component, date) {
  const target = date instanceof Date ? date : new Date(date);
  const candidates = records.filter(r => (r.Component || "").trim().toUpperCase() === component.toUpperCase())
    .map(r => ({...r, _date: parseDate(r.Effective_From)}))
    .filter(r => r._date && r._date <= target).sort((a,b)=>a._date-b._date);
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
async function loadLocalCSV(path) {
  try { const response=await fetch(path,{cache:"no-store"}); if(!response.ok) throw new Error(`${response.status} ${response.statusText}`); return parseCSV(await response.text()); }
  catch(error) { console.warn("Could not load",path,error); return []; }
}
async function loadR2CSV(file) {
  const response = await fetch(`${API_BASE}/api/files/read?file=${encodeURIComponent(file)}`, {
    method: "GET", credentials: "include", cache: "no-store"
  });
  if (!response.ok) throw new Error(`R2 ${file}: HTTP ${response.status}`);
  return parseCSV(await response.text());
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
function money(value) {
  const n=Number(value);
  return value === "" || value == null || !Number.isFinite(n) ? "—" :
    "₹" + n.toLocaleString("en-IN",{maximumFractionDigits:2});
}
function monthLabel(iso) {
  const [year,month]=iso.split("-").map(Number);
  return new Date(year,month-1,1).toLocaleString("en-IN",{month:"short",year:"2-digit"});
}
function indexComponents(rows, month) {
  const result={};
  for (const row of rows.filter(r=>r.month===month)) result[row.component]=row.amount;
  return result;
}
function renderSalary(earnings, deductions, summary, fy) {
  const salaryRows=document.querySelector("#salary-rows");
  const months=[...new Set(summary.filter(r=>r.financial_year===fy).map(r=>r.month))].sort();
  if (!months.length) {
    salaryRows.innerHTML='<tr><td colspan="10" class="empty">No payroll summary records found for this financial year.</td></tr>';
    return;
  }
  const summaries=summary.filter(r=>r.financial_year===fy);
  const total=key=>summaries.reduce((sum,r)=>sum+(Number(r[key])||0),0);
  document.querySelector("#annual-gross").textContent=money(total("gross_pay"));
  document.querySelector("#annual-deductions").textContent=money(total("total_deduction"));
  document.querySelector("#annual-net").textContent=money(total("net_pay"));
  salaryRows.innerHTML=months.map(month=>{
    const e=indexComponents(earnings,month), d=indexComponents(deductions,month);
    const s=summaries.find(r=>r.month===month)||{};
    const rate=(name)=> {
      const amount=Number(e[name]||0), basic=Number(e["Basic"]||0);
      return basic ? `${(amount/basic*100).toFixed(1)}%` : "—";
    };
    return `<tr>
      <td>${escapeHTML(monthLabel(month))}</td>
      <td>${money(e["Basic"])}</td>
      <td>${rate("DA")}</td>
      <td>${money(e["DA"])}</td>
      <td>${money(e["CA Allowance"])}</td>
      <td>${money(e["Shift Allowance"])}</td>
      <td>${money(d["EPF"])}</td>
      <td>${money(d["VPF"])}</td>
      <td>${money(d["HPL Deduction Current"])}</td>
      <td>${money(s.net_pay)}</td>
    </tr>`;
  }).join("");
  document.querySelector("#salary-data-status").textContent =
    `Loaded ${months.length} monthly payroll records from private R2 storage for FY ${fy}. Figures are source records, not recalculated estimates.`;
}

function renderBenefitValues(rows, fy) {
  const selected = rows.filter(r => r.financial_year === fy);
  const groups = [
    { key: "Non-taxable section", title: "Non-taxable section", icon: "＋", cls: "green" },
    { key: "Taxable section", title: "Taxable section", icon: "§", cls: "amber" }
  ];
  document.querySelector("#benefit-value-groups").innerHTML = groups.map(group => {
    const items = selected.filter(r => r.classification === group.key);
    const body = items.length ? `<div class="benefit-list">${items.map(r => `
      <div class="benefit-row">
        <span>${escapeHTML(r.benefit || "Unlabelled benefit")}</span>
        <strong>${money(r.amount_or_value)}</strong>
      </div>`).join("")}</div>` : '<p class="empty">No records for this financial year.</p>';
    return `<article class="info-card">
      <div class="card-icon ${group.cls}">${group.icon}</div>
      <h3>${group.title}</h3>
      ${body}
    </article>`;
  }).join("");
}
function renderMonthlyClaims(rows, fy) {
  const selected = rows.filter(r => r.financial_year === fy);
  const target = document.querySelector("#monthly-claims-rows");
  target.innerHTML = selected.length ? selected.map(r => `
    <tr><td>${escapeHTML(monthLabel(r.month))}</td>
    <td>${escapeHTML(r.claim_type || "—")}</td>
    <td>${money(r.amount)}</td></tr>`).join("") :
    '<tr><td colspan="3" class="empty">No monthly claims for this financial year.</td></tr>';
}
function renderClaimRegister(rows, fy) {
  const selected = rows.filter(r => r.financial_year === fy);
  const target = document.querySelector("#claim-register-rows");
  target.innerHTML = selected.length ? selected.map(r => `
    <tr><td>${escapeHTML(r.source_row || "—")}</td>
    <td>${escapeHTML(r.claim_type || "—")}</td>
    <td>${money(r.amount)}</td>
    <td>${escapeHTML(r.source_formula || "—")}</td></tr>`).join("") :
    '<tr><td colspan="4" class="empty">No claim-register entries for this financial year.</td></tr>';
}
function renderBenefits(data, fy) {
  renderBenefitValues(data.values, fy);
  renderMonthlyClaims(data.monthly, fy);
  renderClaimRegister(data.register, fy);
  const count = data.values.filter(r=>r.financial_year===fy).length +
    data.monthly.filter(r=>r.financial_year===fy).length +
    data.register.filter(r=>r.financial_year===fy).length;
  document.querySelector("#benefits-status").textContent = `${count} source records · FY ${fy}`;
}


function taxAmount(value) {
  if (value === "" || value == null) return "—";
  const n = Number(value);
  return Number.isFinite(n) ? money(n) : String(value);
}
function renderTaxRows(targetId, rows) {
  const target = document.querySelector(`#${targetId}`);
  target.innerHTML = rows.length ? rows.map(r => `
    <tr>
      <td>${escapeHTML(r.particular || "—")}</td>
      <td>${taxAmount(r.amount)}</td>
      <td>${escapeHTML(r.source_cell || "—")}</td>
    </tr>`).join("") : '<tr><td colspan="3" class="empty">No source values for this financial year.</td></tr>';
}
function renderTax(rows, fy) {
  const selected = rows.filter(r => r.financial_year === fy);
  const oldRows = selected.filter(r => r.regime === "Old");
  const newRows = selected.filter(r => r.regime === "New");
  const supportRows = selected.filter(r => r.regime === "Supporting inputs");
  const findAmount = (list, particular) => {
    const row = list.find(r => r.particular === particular);
    return row ? taxAmount(row.amount) : "—";
  };
  document.querySelector("#tax-regime-cards").innerHTML = `
    <article class="info-card">
      <h3>Old tax regime</h3>
      <p class="large-dash">${findAmount(oldRows,"Total Tax Payable")}</p>
      <small>Historical source value · Total Tax Payable</small>
      <p class="footnote">Taxable income: ${findAmount(oldRows,"Taxable Income")}</p>
    </article>
    <article class="info-card">
      <h3>New tax regime</h3>
      <p class="large-dash">${findAmount(newRows,"Total Tax Payable")}</p>
      <small>Historical source value · Total Tax Payable</small>
      <p class="footnote">Taxable income: ${findAmount(newRows,"Taxable Income")}</p>
    </article>`;
  renderTaxRows("tax-old-rows", oldRows);
  renderTaxRows("tax-new-rows", newRows);
  renderTaxRows("tax-support-rows", supportRows);
  document.querySelector("#tax-status").textContent = `${selected.length} source values · FY ${fy}`;
}

async function init() {
  const fySelect=document.querySelector("#fy-select");
  FY_LIST.forEach(fy=>{const option=document.createElement("option");option.value=fy;option.textContent=`FY ${fy}`;fySelect.append(option);});
  fySelect.value="2025-26";
  document.querySelectorAll(".tab").forEach(button=>button.addEventListener("click",()=>{
    document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===button));
    document.querySelectorAll(".panel").forEach(x=>x.classList.toggle("active",x.id===`panel-${button.dataset.tab}`));
  }));
  const [da,allowances,deductions] = await Promise.all([
    loadLocalCSV("data/configuration/da_rate.csv"),
    loadLocalCSV("data/configuration/allowance_rates.csv"),
    loadLocalCSV("data/configuration/deduction_rates.csv")
  ]);
  renderRateSummary(da,allowances,deductions);
  const sampleDate = new Date(2026,0,1);
  const modeRows = await loadLocalCSV("data/configuration/accommodation.csv");
  const mode = modeRows.filter(r=>{const d=parseDate(r.Effective_From);return d&&d<=sampleDate;}).sort((a,b)=>parseDate(a.Effective_From)-parseDate(b.Effective_From)).at(-1);
  if(mode) document.querySelector("#accommodation-mode").textContent=mode.Mode;

  const status=document.querySelector("#salary-data-status");
  try {
    status.textContent="Authenticating and loading private salary records…";
    const [earnings,deductionsData,payroll] = await Promise.all([
      loadR2CSV("monthly_earnings"),
      loadR2CSV("monthly_deductions"),
      loadR2CSV("monthly_payroll_summary")
    ]);
    window.__salaryR2Data={earnings,deductions:deductionsData,payroll};
    renderSalary(earnings,deductionsData,payroll,fySelect.value);
    fySelect.addEventListener("change",()=>renderSalary(earnings,deductionsData,payroll,fySelect.value));
  } catch(error) {
    console.error("Private R2 salary loading failed:",error);
    status.textContent=`Could not load private salary records: ${error.message}. Complete Cloudflare Access login and refresh.`;
    document.querySelector("#salary-rows").innerHTML='<tr><td colspan="10" class="empty">Private salary data is unavailable. Check Cloudflare Access authentication and API connectivity.</td></tr>';
  }

  const benefitsStatus = document.querySelector("#benefits-status");
  try {
    const [monthlyClaims, claimRegister, benefitValues] = await Promise.all([
      loadR2CSV("monthly_claims"),
      loadR2CSV("claim_register"),
      loadR2CSV("benefit_values")
    ]);
    window.__benefitsR2Data = {
      monthly: monthlyClaims,
      register: claimRegister,
      values: benefitValues
    };
    renderBenefits(window.__benefitsR2Data, fySelect.value);
    fySelect.addEventListener("change", () => renderBenefits(window.__benefitsR2Data, fySelect.value));
  } catch(error) {
    console.error("Private R2 benefits loading failed:", error);
    benefitsStatus.textContent = `Could not load Benefits: ${error.message}`;
    document.querySelector("#benefit-value-groups").innerHTML =
      '<article class="info-card"><p class="empty">Benefits data unavailable. Check Access authentication and the Worker file allowlist.</p></article>';
    document.querySelector("#monthly-claims-rows").innerHTML =
      '<tr><td colspan="3" class="empty">Benefits data unavailable.</td></tr>';
    document.querySelector("#claim-register-rows").innerHTML =
      '<tr><td colspan="4" class="empty">Benefits data unavailable.</td></tr>';
  }

  try {
    const taxRows = await loadR2CSV("annual_tax_source_values");
    window.__taxR2Data = taxRows;
    renderTax(taxRows, fySelect.value);
    fySelect.addEventListener("change", () => renderTax(window.__taxR2Data, fySelect.value));
  } catch(error) {
    console.error("Private R2 tax loading failed:", error);
    document.querySelector("#tax-status").textContent = `Could not load tax records: ${error.message}`;
    for (const id of ["tax-old-rows","tax-new-rows","tax-support-rows"]) {
      document.querySelector(`#${id}`).innerHTML = '<tr><td colspan="3" class="empty">Tax source records unavailable.</td></tr>';
    }
  }
}
document.addEventListener("DOMContentLoaded",init);
