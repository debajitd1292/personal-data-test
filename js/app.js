const FY_LIST = ["2026-27", "2025-26", "2024-25", "2023-24", "2022-23", "2021-22", "2020-21", "2019-20", "2018-19", "2017-18", "2016-17", "2015-16", "2014-15", "2013-14"];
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
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`${API_BASE}/api/files/read?file=${encodeURIComponent(file)}`, {
      method: "GET", credentials: "include", cache: "no-store", signal: controller.signal
    });
    if (!response.ok) throw new Error(`R2 ${file}: HTTP ${response.status}`);
    return parseCSV(await response.text());
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`R2 ${file}: request timed out after 20 seconds. Check Cloudflare Access and the Worker response.`);
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
function renderRateSummary(da, allowances, deductions, fixedDeductions=[]) {
  const items = [
    ...da.map(r=>({name:`DA · from ${r.Effective_From}`,value:`${r.Rate}%`})),
    ...allowances.map(r=>({name:`${r.Component} · from ${r.Effective_From}`,value:`${r.Rate}%`})),
    ...deductions.map(r=>({name:`${r.Component} · from ${r.Effective_From}`,value:`${r.Rate}%`})),
    ...fixedDeductions.map(r=>({name:`${r.Component} · from ${r.Effective_From}`,value:money(r.Amount)+` / month`}))
  ];
  document.querySelector("#rate-summary").innerHTML = items.length
    ? items.map(x=>`<div class="rate-item"><span>${escapeHTML(x.name)}</span><strong>${escapeHTML(x.value)}</strong></div>`).join("")
    : '<div class="empty">No configuration CSV records found.</div>';
}
function escapeHTML(value) { return String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function money(value) {
  const n=Number(value);
  return value === "" || value == null || !Number.isFinite(n) ? "—" :
    "₹" + n.toLocaleString("en-IN",{maximumFractionDigits:0});
}
function tableMoney(value) {
  const n=Number(value);
  return value===""||value==null||!Number.isFinite(n)||n===0 ? "" : money(n);
}
function tableNumber(value) {
  const n=Number(value);
  return value===""||value==null||!Number.isFinite(n)||n===0 ? "" : String(n);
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

function normalizeComponent(value){return String(value||"").toLowerCase().replace(/[^a-z0-9]/g,"");}
function fixedAmountAt(rows, component, date){
  const matches=rows.filter(r=>normalizeComponent(r.Component)===normalizeComponent(component))
    .map(r=>({...r,_date:parseDate(r.Effective_From)}))
    .filter(r=>r._date&&r._date<=date).sort((a,b)=>a._date-b._date);
  return matches.length?Number(matches[matches.length-1].Amount)||0:0;
}
function inputValue(source,names){
  for(const name of names){const key=Object.keys(source).find(k=>normalizeComponent(k)===normalizeComponent(name));if(key!==undefined&&source[key]!==""&&source[key]!=null)return Number(source[key])||0;}
  return 0;
}
function calculateInputMonth(inputRows, config, fy, month){
  const source=Object.fromEntries(inputRows.filter(r=>r.financial_year===fy&&r.month===month).map(r=>[r.component,r.amount]));
  const date=new Date(Number(month.slice(0,4)),Number(month.slice(5,7))-1,1);
  const basicScale=inputValue(source,["Basic Scale"]);
  const hplCurrent=inputValue(source,["HPL Deduction Current"]);
  const basic=Math.max(0,basicScale-hplCurrent);
  const daRate=latestDA(config.da,date);
  const rate=name=>latestEffectiveRate(config.allowances,name,date);
  const deductionRate=name=>latestEffectiveRate(config.deductions,name,date);
  // Percentage-based components use Basic Scale before HPL.
  // EPF and VPF use Basic Pay after HPL plus DA calculated on Basic Scale.
  const da=daRate?basicScale*daRate.rate/100:0;
  const caRate=rate("CA"),neRate=rate("NE"),hraRate=rate("HRA");
  const seRate=date<=new Date(2022,2,31)?(rate("SE")||{rate:4}):null;
  const epfRate=deductionRate("EPF"),vpfRate=deductionRate("VPF"),hrrRate=deductionRate("HRR");
  const basicPlusDA=basic+da;
  const modeRows=config.accommodation.filter(r=>{const d=parseDate(r.Effective_From);return d&&d<=date;}).sort((a,b)=>parseDate(a.Effective_From)-parseDate(b.Effective_From));
  const mode=String(modeRows.at(-1)?.Mode||"LEASE").toUpperCase();
  const useHra=mode==="HRA";
  const fixed=name=>fixedAmountAt(config.fixed,name,date);
  const earnings=[
    ["Basic Pay",basic],["DA",da],...(seRate?[["Special Allowance (SE)",basicScale*seRate.rate/100]]:[]),["CA Allowance",caRate?basicScale*caRate.rate/100:0],
    ["NE Allowance",neRate?basicScale*neRate.rate/100:0],
    ["Shift Allowance",inputValue(source,["Shift Allowance"])],
    ["HRA",useHra&&hraRate?basicScale*hraRate.rate/100:0],
    ["Out of Pocket",inputValue(source,["Out of Pocket"])],
    ["C.OFF Encashment",inputValue(source,["C Off Encashment"])],
    ["PRP",inputValue(source,["PRP"])],
    ["Other Allowances",inputValue(source,["Other Allowances","Other Allowance"])]
  ];
  const hplArrears=inputValue(source,["HPL Deduction Arrears","HPL Deduction Arrear"]);
  const deductions=[
    ["EPF",epfRate?basicPlusDA*epfRate.rate/100:0],
    ["VPF",vpfRate?basicPlusDA*vpfRate.rate/100:0],
    ["TDS",inputValue(source,["TDS"])],
    ["Professional Tax",fixed("Professional Tax")],
    ["HRR",mode==="LEASE"&&hrrRate?basicScale*hrrRate.rate/100:0],
    ["Meal Coupon",fixed("Meal Coupon")],
    ["BOA",fixed("BOA")],
    ["SWC",fixed("SWC")],
    ["EPF Arr Deductions",-inputValue(source,["EPF Arr Deductions","EPF Arr Deduction","EPF Arrear Deductions","EPF Arrear Deduction"])],
    ["Other Deductions",inputValue(source,["Other Deductions","Other Deduction"])]
  ];
  // HPL arrears reduce Gross Pay; EPF arrear deductions offset regular deductions.
  const gross=earnings.reduce((n,x)=>n+x[1],0)-hplArrears;
  const totalDeduction=deductions.reduce((n,x)=>n+x[1],0);
  return {month,basicScale,basic,hplCurrent,hplArrears,earnings,deductions,gross,totalDeduction,net:gross-totalDeduction,da,mode};
}
function renderInputSalary(inputRows, config, fy, arrearRows=[]){
  const months=[...new Set(inputRows.filter(r=>r.financial_year===fy&&String(r.record_type||"").toUpperCase()==="INPUT"&&monthWithinFYToDate(r.month,fy)).map(r=>r.month))].sort();
  const target=document.querySelector("#salary-rows");
  if(!months.length){document.querySelector("#annual-gross").textContent="—";document.querySelector("#annual-deductions").textContent="—";document.querySelector("#annual-net").textContent="—";target.innerHTML='<tr><td colspan="13" class="empty">No INPUT records found for FY '+escapeHTML(fy)+'.</td></tr>';document.querySelector("#salary-data-status").textContent='No input records are available for FY '+fy+'.';return;}
  const calculated=months.map(m=>calculateInputMonth(inputRows,config,fy,m));
  const arrears=arrearRows.filter(r=>r.financial_year===fy&&months.includes(r.month));
  const arrearByMonth={};
  for(const r of arrears){const m=r.month;if(!arrearByMonth[m])arrearByMonth[m]={};arrearByMonth[m][normalizeComponent(r.component)]=r.amount;}
  const columns=months.flatMap(month=>[{type:"normal",month},...(arrearByMonth[month]? [{type:"arrear",month}]:[])]);
  // Keep the table header aligned with the expanded normal/arrear body columns.
  const headerRow=document.querySelector(".salary-matrix thead tr");
  if(headerRow)headerRow.innerHTML='<th scope="col">Pay component</th>'+columns.map(col=>'<th scope="col">'+(col.type==="arrear"?"Arrear":escapeHTML(monthLabel(col.month).split(" ")[0]))+'</th>').join("");
  const findArrear=(month,names)=>{const obj=arrearByMonth[month]||{};for(const name of names){const key=normalizeComponent(name);if(Object.prototype.hasOwnProperty.call(obj,key))return Number(obj[key])||0;}return 0;};
  const aliases={"CA Allowance":["CA Allowance","CA"],"NE Allowance":["NE Allowance","NE"],"C.OFF Encashment":["C Off Encashment","C.OFF Encashment"],"Other Allowances":["Other Allowances","Other Allowance"],"EPF Arr Deductions":["EPF Arr Deductions","EPF Arr Deduction","EPF Arrear Deductions","EPF Arrear Deduction"]};
  const defs=[["Earnings","earnings"],["Deductions","deductions"]];
  const rowsFor=key=>{const names=[...new Set(calculated.flatMap(x=>x[key].map(y=>y[0])))];return names.map(name=>({name,values:columns.map(col=>col.type==="normal"?(calculated.find(x=>x.month===col.month)?.[key].find(y=>y[0]===name)?.[1]??0):findArrear(col.month,aliases[name]||[name]))}));};
  const earnings=rowsFor("earnings"),deductions=rowsFor("deductions");
  // Keep the arrear deduction component visible even if it is absent from normal monthly inputs.
  if(!deductions.some(r=>r.name==="EPF Arr Deductions"))deductions.push({name:"EPF Arr Deductions",values:columns.map(col=>col.type==="arrear"?findArrear(col.month,aliases["EPF Arr Deductions"]):0)});
  const remarkFor=(month,names,recordType="INPUT")=>{const wanted=names.map(normalizeComponent);const record=inputRows.find(row=>row.financial_year===fy&&row.month===month&&String(row.record_type||"").toUpperCase()===recordType&&wanted.includes(normalizeComponent(row.component)));return String(record?.remark||"").trim();};
  const arrearRemark=(month,names)=>{const wanted=names.map(normalizeComponent);const record=arrears.find(row=>row.month===month&&wanted.includes(normalizeComponent(row.component)));return String(record?.remark||"").trim();};
  const rateFor=(component,month)=>{
    const model=calculated.find(x=>x.month===month),basic=model?.basic||0;
    const rateRows=component==="DA"?config.da:["CA Allowance","NE Allowance","HRA","Special Allowance (SE)"].includes(component)?config.allowances:config.deductions;
    const rateComponent=component==="CA Allowance"?"CA":component==="NE Allowance"?"NE":component==="Special Allowance (SE)"?"SE":component;
    const lookup=component==="DA"?latestDA(rateRows,new Date(Number(month.slice(0,4)),Number(month.slice(5,7))-1,1)):latestEffectiveRate(rateRows,rateComponent,new Date(Number(month.slice(0,4)),Number(month.slice(5,7))-1,1));
    if(!lookup&&component==="Special Allowance (SE)"&&month<="2022-03")return "4%";
    return lookup?lookup.rate+"%":"";
  };
  const label=name=>name==="CA Allowance"?"CA":name;
  const rowHTML=(r,cls)=>'<tr class="'+cls+'"><th scope="row"><span class="salary-component-label">'+escapeHTML(label(r.name))+'</span>'+((r.name!=="DA"&&["CA Allowance","NE Allowance","Special Allowance (SE)","EPF","VPF","HRA","HRR"].includes(r.name)&&rateFor(r.name,months[0]))?'<span class="salary-rate-hint">'+escapeHTML(rateFor(r.name,months[0]))+'</span>':"")+'</th>'+columns.map((col,i)=>{const remark=col.type==="arrear"?arrearRemark(col.month,aliases[r.name]||[r.name]):remarkFor(col.month,aliases[r.name]||[r.name]);return '<td>'+(col.type==="arrear"?"":(r.name==="DA"&&rateFor(r.name,col.month)?'<span class="salary-rate-hint salary-rate-cell">'+escapeHTML(rateFor(r.name,col.month))+'</span>':""))+'<span>'+tableMoney(r.values[i])+'</span>'+(remark?'<span class="salary-cell-remark">'+escapeHTML(remark)+'</span>':"")+'</td>';}).join("")+'</tr>';
  const group=label=>'<tr class="salary-group-row '+(label==="Earnings"?"salary-earnings-group":"salary-deductions-group")+'"><th scope="row">'+label+'</th><td colspan="'+columns.length+'"></td></tr>';
  const specialRow=(labelText,key,names)=>'<tr class="salary-deduction-row"><th scope="row">'+labelText+'</th>'+columns.map(col=>{const x=col.type==="normal"?calculated.find(v=>v.month===col.month):null;const value=col.type==="normal"?(key==="basicScale"?x.basicScale:key==="hplCurrent"?x.hplCurrent:x.hplArrears):findArrear(col.month,names);const remark=col.type==="normal"?remarkFor(col.month,names):arrearRemark(col.month,names);return '<td><span>'+tableMoney(value)+'</span>'+(remark?'<span class="salary-cell-remark">'+escapeHTML(remark)+'</span>':"")+'</td>';}).join("")+'</tr>';
  const arrearTotals=key=>months.reduce((sum,m)=>sum+findArrear(m,[key]),0);
  const annualGross=calculated.reduce((n,x)=>n+x.gross,0)+arrearTotals("Gross Pay");
  const annualDeduction=calculated.reduce((n,x)=>n+x.totalDeduction,0)+arrearTotals("Total Deduction");
  const annualNet=calculated.reduce((n,x)=>n+x.net,0)+arrearTotals("Net Pay");
  const totalRow=(labelText,key)=>'<tr class="salary-total-row"><th scope="row">'+labelText+'</th>'+columns.map(col=>{const x=col.type==="normal"?calculated.find(v=>v.month===col.month):null;const val=col.type==="normal"?x[key]:findArrear(col.month,[labelText]);return '<td>'+tableMoney(val)+'</td>';}).join("")+'</tr>';
  target.innerHTML='<tr class="salary-pay-scale-row"><th scope="row">Basic Scale</th>'+columns.map(col=>'<td>'+tableMoney(col.type==="normal"?calculated.find(x=>x.month===col.month).basicScale:findArrear(col.month,["Basic Scale"]))+'</td>').join("")+'</tr>'+
    group("Earnings")+earnings.map(r=>rowHTML(r,"salary-earning-row")).join("")+
    group("Deductions")+deductions.map(r=>rowHTML(r,"salary-deduction-row")).join("")+
    specialRow("HPL Deduction Current","hplCurrent",["HPL Deduction Current"])+
    specialRow("HPL Deduction Arrears","hplArrears",["HPL Deduction Arrears","HPL Deduction Arrear"])+
    totalRow("Gross Pay","gross")+totalRow("Total Deduction","totalDeduction")+totalRow("Net Pay","net");
  document.querySelector("#annual-gross").textContent=money(annualGross);
  document.querySelector("#annual-deductions").textContent=money(annualDeduction);
  document.querySelector("#annual-net").textContent=money(annualNet);
  document.querySelector("#salary-data-status").textContent='FY '+fy+' · '+months.length+' monthly records'+(arrears.length?' · '+new Set(arrears.map(r=>r.month)).size+' arrear month(s)':'');
  return calculated;
}
function renderSalary(earnings, deductions, summary, fy) {
  const salaryRows=document.querySelector("#salary-rows");
  const summaries=summary.filter(r=>r.financial_year===fy);
  const months=[...new Set(summaries.map(r=>r.month).filter(m=>monthWithinFYToDate(m,fy)))].sort();
  if (!months.length) {
    document.querySelector("#annual-gross").textContent="—";
    document.querySelector("#annual-deductions").textContent="—";
    document.querySelector("#annual-net").textContent="—";
    salaryRows.innerHTML='<tr><td colspan="13" class="empty">No payroll summary records found for this financial year.</td></tr>';
    document.querySelector("#salary-data-status").textContent=`No payroll records are available for FY ${fy}.`;
    return;
  }
  const summaryByMonth=Object.fromEntries(summaries.map(r=>[r.month,r]));
  const earningByMonth=Object.fromEntries(months.map(m=>[m,indexComponents(earnings,m)]));
  const deductionByMonth=Object.fromEntries(months.map(m=>[m,indexComponents(deductions,m)]));
  const norm=s=>String(s||"").toLowerCase().replace(/[^a-z0-9]/g,"");
  const get=(source,names)=>{for(const name of names){const key=Object.keys(source).find(k=>norm(k)===norm(name));if(key!==undefined&&source[key]!==""&&source[key]!=null)return source[key];}return null;};
  const value=v=>v==null||v===""?"":tableMoney(v);
  const hplCurrent=m=>Number(get(deductionByMonth[m],["HPL Deduction Current","HPL Deduction","HPL"])||0);
  const hplArrears=m=>Number(get(deductionByMonth[m],["HPL Deduction Arrears","HPL Arrears"])||0);
  const basicScale=m=>Number(get(earningByMonth[m],["Basic Scale","Pay Scale","Basic"])||0);
  const basicPay=m=>get(earningByMonth[m],["Basic Pay"])??(basicScale(m)-hplCurrent(m));
  const percentage=(amount,base)=>base>0&&amount!=null?(Number(amount)/base*100).toFixed(1)+"%":null;
  const earningDefs=[
    ["Basic Pay",m=>basicPay(m)],
    ["DA",m=>get(earningByMonth[m],["DA"])],
    ["CA",m=>get(earningByMonth[m],["CA","CA Allowance"])],
    ["NE Allowance",m=>get(earningByMonth[m],["NE Allowance","NE"])],
    ["Shift Allowance",m=>get(earningByMonth[m],["Shift Allowance"])],
    ["HRA",m=>get(earningByMonth[m],["HRA"])],
    ["Out of Pocket",m=>get(earningByMonth[m],["Out of Pocket","Out-of-Pocket"])],
    ["C.OFF Encashment",m=>get(earningByMonth[m],["C.OFF Encashment","CO Encashment","C Off Encashment"])],
    ["PRP",m=>get(earningByMonth[m],["PRP"])],
    ["Other Allowances",m=>get(earningByMonth[m],["Other Allowances","Other Allowance"])]
  ];
  const deductionDefs=[
    ["EPF",m=>get(deductionByMonth[m],["EPF"])],
    ["VPF",m=>get(deductionByMonth[m],["VPF"])],
    ["TDS",m=>get(deductionByMonth[m],["TDS"])],
    ["Professional Tax",m=>get(deductionByMonth[m],["Professional Tax","Prof. Tax","PT"])],
    ["HRR",m=>get(deductionByMonth[m],["HRR"])],
    ["Meal Coupon",m=>get(deductionByMonth[m],["Meal Coupon"])],
    ["BOA",m=>get(deductionByMonth[m],["BOA"])],
    ["SWC",m=>get(deductionByMonth[m],["SWC"])],
    ["Other Deductions",m=>get(deductionByMonth[m],["Other Deductions","Other Deduction"])]
  ];
  const percentFor=(name,m)=>{
    const e=earningByMonth[m],d=deductionByMonth[m],scale=basicScale(m),da=Number(get(e,["DA"])||0);
    if(name==="DA")return percentage(da,scale);
    if(name==="CA")return percentage(get(e,["CA","CA Allowance"]),scale);
    if(name==="NE Allowance")return percentage(get(e,["NE Allowance","NE"]),scale);
    if(name==="EPF"||name==="VPF")return percentage(get(d,[name]),basicPay(m)+da);
    return null;
  };
  const groupRow=(label,cls)=>`<tr class="salary-group-row ${cls}"><th scope="row">${label}</th><td colspan="12"></td></tr>`;
  const componentRow=(def,kind)=>{
    const [label,getter]=def,cls=kind==="earning"?"salary-earning-row":"salary-deduction-row";
    const labelRate=label==="DA"?null:months.map(m=>percentFor(label,m)).find(Boolean);
    return `<tr class="${cls}"><th scope="row"><span class="salary-component-label">${escapeHTML(label)}</span>${labelRate?`<span class="salary-rate-hint">${labelRate}</span>`:""}</th>${months.map(m=>`<td>${label==="DA"&&percentFor(label,m)?`<span class="salary-rate-hint salary-rate-cell">${percentFor(label,m)}</span>`:""}<span>${value(getter(m))}</span></td>`).join("")}</tr>`;
  };
  const specialRow=(label,getter)=>`<tr class="salary-deduction-row"><th scope="row"><span class="salary-component-label">${label}</span></th>${months.map(m=>`<td><span>${value(getter(m))}</span></td>`).join("")}</tr>`;
  const totals=[["Gross Pay","gross_pay"],["Total Deduction","total_deduction"],["Net Pay","net_pay"]];
  salaryRows.innerHTML=
    `<tr class="salary-pay-scale-row"><th scope="row">Basic Scale</th>${months.map(m=>`<td>${value(basicScale(m))}</td>`).join("")}</tr>`+
    groupRow("Earnings","salary-earnings-group")+
    earningDefs.map(d=>componentRow(d,"earning")).join("")+
    groupRow("Deductions","salary-deductions-group")+
    deductionDefs.map(d=>componentRow(d,"deduction")).join("")+
    specialRow("HPL Deduction Current",hplCurrent)+
    specialRow("HPL Deduction Arrears",hplArrears)+
    totals.map(([label,key])=>`<tr class="salary-total-row salary-${key.replace(/_/g,"-")}"><th scope="row">${label}</th>${months.map(m=>`<td>${value(summaryByMonth[m]?.[key])}</td>`).join("")}</tr>`).join("");
  const total=key=>summaries.reduce((sum,r)=>sum+(Number(r[key])||0),0);
  document.querySelector("#annual-gross").textContent=money(total("gross_pay"));
  document.querySelector("#annual-deductions").textContent=money(total("total_deduction"));
  document.querySelector("#annual-net").textContent=money(total("net_pay"));
  document.querySelector("#salary-data-status").textContent=`Loaded ${months.length} monthly payroll records from private R2 storage for FY ${fy}. Figures are historical source records; Basic Pay is shown after HPL deduction where available.`;
}
function monthsElapsedInFY(fy, now=new Date()) {
  const startYear=Number(String(fy).slice(0,4));
  if(!Number.isFinite(startYear)) return 0;
  const fyStart=new Date(startYear,3,1);
  const nextFY=new Date(startYear+1,3,1);
  if(now<fyStart) return 0;
  if(now>=nextFY) return 12;
  return Math.min(12,Math.max(0,(now.getFullYear()-startYear)*12+now.getMonth()-3+1));
}
function monthWithinFYToDate(month,fy,now=new Date()) {
  const key=String(month||"");
  const startYear=Number(String(fy).slice(0,4));
  if(!/^\d{4}-\d{2}$/.test(key)||!Number.isFinite(startYear)) return false;
  const fyStart=`${startYear}-04`;
  const fyEnd=`${startYear+1}-03`;
  const currentMonth=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}`;
  return key>=fyStart&&key<=fyEnd&&key<=currentMonth;
}
function getLeaseTaxableValue(fy, accommodationRows=[], salaryData=null) {
  const startYear=Number(String(fy).slice(0,4));
  if(!Number.isFinite(startYear)||!accommodationRows.length) return 0;
  const elapsed=monthsElapsedInFY(fy);
  let total=0;
  for(let offset=0;offset<elapsed;offset++){
    const monthDate=new Date(startYear,3+offset,1);
    const monthKey=monthDate.getFullYear()+"-"+String(monthDate.getMonth()+1).padStart(2,"0");
    const active=accommodationRows
      .map(row=>({row,date:parseDate(row.Effective_From)}))
      .filter(x=>x.date&&x.date<=monthDate)
      .sort((a,b)=>a.date-b.date)
      .at(-1)?.row;
    if(String(active?.Mode||"").trim().toUpperCase()!=="LEASE") continue;
    const rawRate=active.Lease_Monthly_Rent??active.lease_monthly_rent??active.lease_rate??active.monthly_rent;
    const rent=rawRate==null||String(rawRate).trim()===""?17500:claimNumber(rawRate);
    let hrr=0;
    if(salaryData?.inputRows?.length&&salaryData?.config){
      const model=calculateInputMonth(salaryData.inputRows,salaryData.config,fy,monthKey);
      hrr=claimNumber(model.deductions.find(x=>x[0]==="HRR")?.[1]);
    } else if(salaryData?.config){
      const basicRow=(salaryData.earnings||[]).find(r=>r.financial_year===fy&&r.month===monthKey&&["Basic","Basic Pay","Basic Scale"].includes(String(r.component||"").trim()));
      const rate=latestEffectiveRate(salaryData.config.deductions,"HRR",monthDate);
      hrr=rate?claimNumber(basicRow?.amount)*rate.rate/100:0;
    }
    total+=rent-hrr;
  }
  return total;
}
function getReimbursementTaxableTotals(claimsData, fy) {
  if(!claimsData) return {medical:0,spectacles:0};
  const withinDate=row=>{
    const d=parseDate(row.reimbursement_date);
    return d&&claimRecordFY(row)===fy&&monthWithinFYToDate(d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0"),fy);
  };
  const medical=(claimsData.medical||[])
    .filter(row=>withinDate(row)&&String(row.reimbursement_date||"").trim())
    .reduce((sum,row)=>sum+claimNumber(row.reimbursed_amount),0);
  const spectacles=(claimsData.other||[])
    .filter(row=>String(row.category||"").toLowerCase().includes("spectacle")&&withinDate(row)&&String(row.reimbursement_date||"").trim())
    .reduce((sum,row)=>sum+claimNumber(row.reimbursed_amount),0);
  return {medical,spectacles};
}
function renderBenefitValues(rows, fy, claimTotals={}, reimbursementTotals={medical:0,spectacles:0}, leaseValue=0) {
  const elapsedMonths=monthsElapsedInFY(fy);
  const selected = rows.filter(r => r.financial_year === fy);
  const groups = [
    { key: "Non-taxable section", title: "Non-taxable section", icon: "＋", cls: "green" },
    { key: "Taxable section", title: "Taxable section", icon: "§", cls: "amber" }
  ];
  document.querySelector("#benefit-value-groups").innerHTML = groups.map(group => {
    let items = selected.filter(r => r.classification === group.key);
    if(group.key==="Taxable section"){
      items=items.filter(r=>{
        const key=String(r.benefit||"").toLowerCase().replace(/[^a-z]/g,"");
        return !key.includes("medicalreimbursement")&&!key.includes("spectacle")&&!key.includes("lease");
      });
      items=items.concat([
        {benefit:"Medical Reimbursement",amount_or_value:reimbursementTotals.medical},
        {benefit:"Spectacles Reimbursement",amount_or_value:reimbursementTotals.spectacles},
        {benefit:"Lease Value",amount_or_value:leaseValue}
      ]);
    }
    const body = items.length ? `<div class="benefit-list">${items.map(r => {
      const key=String(r.benefit||"").trim().toLowerCase();
      const computed=key.includes("mobile bill")?claimTotals.mobile:key==="cmer"?claimTotals.cmer:undefined;
      return `<div class="benefit-row"><span>${escapeHTML(r.benefit || "Unlabelled benefit")}</span><strong>${computed===undefined?money(r.amount_or_value):money(computed)}</strong></div>`;
    }).join("")}</div>` : '<p class="empty">No records for this financial year.</p>';
    return `<article class="info-card"><div class="card-icon ${group.cls}">${group.icon}</div><h3>${group.title}</h3>${body}</article>`;
  }).join("");
}

function getMonthlyClaimTotals(rows, fy) {
  const selected=rows.filter(r=>r.financial_year===fy&&monthWithinFYToDate(r.month,fy));
  const byMonth=new Map(), totals={mobile:0,cmer:0};
  for(const row of selected){
    const month=row.month;
    if(!byMonth.has(month)) byMonth.set(month,{});
    const key=String(row.claim_type||"").trim().toLowerCase();
    const column=key.includes("mobile")?"mobile":key.includes("cmer")?"cmer":null;
    if(!column) continue;
    const amount=Number(row.amount)||0;
    byMonth.get(month)[column]=(Number(byMonth.get(month)[column])||0)+amount;
    totals[column]+=amount;
  }
  return {byMonth,totals};
}
function renderMonthlyClaims(rows, fy) {
  const {byMonth,totals}=getMonthlyClaimTotals(rows,fy);
  const months=[...byMonth.keys()].sort();
  const target=document.querySelector("#monthly-claims-rows");
  target.innerHTML=months.length?months.map(month=>{
    const values=byMonth.get(month);
    return `<tr><th scope="row">${escapeHTML(monthLabel(month))}</th><td>${values.mobile==null?"":tableMoney(values.mobile)}</td><td>${values.cmer==null?"":tableMoney(values.cmer)}</td></tr>`;
  }).join("")+`<tr class="claims-total-row"><th scope="row">Total</th><td>${tableMoney(totals.mobile)}</td><td>${tableMoney(totals.cmer)}</td></tr>`:'<tr><td colspan="3" class="empty">No monthly claims for this financial year.</td></tr>';
  return totals;
}

function renderClaimRegister(rows, fy) {
  const selected = rows.filter(r => r.financial_year === fy);
  const target = document.querySelector("#claim-register-rows");
  target.innerHTML = selected.length ? selected.map(r => `
    <tr><td>${escapeHTML(r.claim_type || "—")}</td>
    <td>${tableMoney(r.amount)}</td></tr>`).join("") :
    '<tr><td colspan="2" class="empty">No claim-register entries for this financial year.</td></tr>';
}

function renderBenefits(data, fy) {
  const claimTotals=renderMonthlyClaims(data.monthly, fy);
  const reimbursementTotals=getReimbursementTaxableTotals(window.__claimsR2Data,fy);
  const leaseValue=getLeaseTaxableValue(fy,window.__accommodationRows||[],window.__salaryR2Data||null);
  renderBenefitValues(data.values, fy, claimTotals, reimbursementTotals, leaseValue);
  const count = data.values.filter(r=>r.financial_year===fy).length +
    data.monthly.filter(r=>r.financial_year===fy).length;
  document.querySelector("#benefits-status").textContent = `${count} benefit and monthly claim records · FY ${fy} · ${monthsElapsedInFY(fy)} of 12 months`;
}



function claimDateDisplay(value){return String(value||"").trim()||"Not Recorded";}
function claimRecordFY(row){const d=parseDate(row.reimbursement_date);if(!d)return "Pending";const start=d.getMonth()>=3?d.getFullYear():d.getFullYear()-1;return String(start)+"-"+String((start+1)%100).padStart(2,"0");}
function claimFYMatch(row,fy){return fy==="ALL" || claimRecordFY(row)===fy;}
function nonReimbursementFYMatch(row,fy){return fy==="ALL" || String(row.financial_year||"Not Recorded")===fy;}
function claimNumber(value){const n=Number(value);return value==null||value===""||!Number.isFinite(n)?0:n;}
function renderClaims(data,fy){
  const medical=data.medical.filter(r=>claimFYMatch(r,fy));
  const other=data.other.filter(r=>claimFYMatch(r,fy));
  const all=medical.concat(other);
  const claimed=all.reduce((n,r)=>n+claimNumber(r.claimed_amount),0);
  const reimbursed=all.reduce((n,r)=>n+claimNumber(r.reimbursed_amount),0);
  document.querySelector("#claims-total-claimed").textContent=money(claimed);
  document.querySelector("#claims-total-reimbursed").textContent=money(reimbursed);
  document.querySelector("#claims-pending-count").textContent=String(all.filter(r=>!r.reimbursement_date||claimRecordFY(r)==="Pending").length);
  const categories=new Map();
  for(const r of all){const name=r.category||"Medical";if(!categories.has(name))categories.set(name,{count:0,claimed:0,reimbursed:0});const x=categories.get(name);x.count++;x.claimed+=claimNumber(r.claimed_amount);x.reimbursed+=claimNumber(r.reimbursed_amount);}
  const categorySequence=["Medical","Spectacles","Mobile Handset","Briefcase","Stationary","6.10.C.i","6.10.C.ii","Miscellaneous","Tour"];
  const categoryKey=value=>String(value||"").toLowerCase().replace(/[^a-z0-9]/g,"");
  const categoryAliases={
    "medical":["medical","medicalreimbursement","medicalclaim"],
    "spectacles":["spectacles","spectacle","spectaclereimbursement"],
    "mobilehandset":["mobilehandset","mobilehandsetreimbursement"],
    "briefcase":["briefcase","briefcasereimbursement"],
    "stationary":["stationary","stationery","stationeryreimbursement"],
    "610ci":["610ci","610c1","610ciitem"],
    "610cii":["610cii","610c2","610ciiitem"],
    "miscellaneous":["miscellaneous","misc"],
    "tour":["tour","tourclaim","tourreimbursement"]
  };
  const categoryRank=name=>{const key=categoryKey(name);const idx=categorySequence.findIndex(label=>(categoryAliases[categoryKey(label)]||[categoryKey(label)]).includes(key));return idx<0?categorySequence.length:idx;};
  const summary=[...categories.entries()].sort((a,b)=>categoryRank(a[0])-categoryRank(b[0])||a[0].localeCompare(b[0]));
  document.querySelector("#claims-category-summary").innerHTML=summary.length?summary.map(([name,x])=>"<tr><td>"+escapeHTML(name)+"</td><td>"+x.count+"</td><td>"+tableMoney(x.claimed)+"</td><td>"+tableMoney(x.reimbursed)+"</td></tr>").join(""):'<tr><td colspan="4" class="empty">No claim records for this selection.</td></tr>';
  document.querySelector("#medical-count").textContent=medical.length+" records";
  document.querySelector("#medical-claims-rows").innerHTML=medical.length?medical.map(r=>{const claimed=claimNumber(r.claimed_amount),raw=r.reimbursed_amount,hasReimbursed=raw!==null&&raw!==undefined&&String(raw).trim()!=="";const reimbursed=hasReimbursed?claimNumber(raw):null;const status=!hasReimbursed?"processing":reimbursed===claimed?"settled":"partial";return "<tr class=\"medical-claim-"+status+"\"><td><span class=\"member-pill member-"+status+"\">"+escapeHTML(r.particulars||"—")+"</span></td><td>"+escapeHTML(claimDateDisplay(r.claim_date))+"</td><td>"+tableMoney(claimed)+"</td><td>"+(hasReimbursed?tableMoney(reimbursed):'<span class="processing-label">Processing</span>')+"</td></tr>";}).join(""):'<tr><td colspan="4" class="empty">No medical claims for this financial year.</td></tr>';
  document.querySelector("#other-claims-count").textContent=other.length+" records";
  document.querySelector("#other-claims-rows").innerHTML=other.length?other.map(r=>"<tr><td>"+escapeHTML(r.category||"—")+"</td><td>"+escapeHTML(r.item_or_particulars||r.slab_or_period||"—")+"</td><td>"+escapeHTML(claimDateDisplay(r.claim_date))+"</td><td>"+escapeHTML(claimDateDisplay(r.reimbursement_date))+"</td><td>"+tableMoney(r.claimed_amount)+"</td><td>"+tableMoney(r.reimbursed_amount)+"</td></tr>").join(""):'<tr><td colspan="6" class="empty">No other claims for this financial year.</td></tr>';
  const eligibilityDate=value=>parseDate(value);
  const fmtEligibilityDate=date=>date?String(date.getDate()).padStart(2,"0")+"-"+String(date.getMonth()+1).padStart(2,"0")+"-"+date.getFullYear():"—";
  const addEligibilityYears=(date,years)=>{const d=new Date(date);d.setFullYear(d.getFullYear()+years);return d;};
  const keyEligibility=value=>String(value||"").toLowerCase().replace(/[^a-z0-9]/g,"");
  const isCategory=(value,kind)=>{const k=keyEligibility(value);if(kind==="mobile")return k.includes("mobilehandset");if(kind==="spectacles")return k.includes("spectacle");if(kind==="briefcase")return k.includes("briefcase");return false;};
  const sourceEligibility=data.eligibility||[];
  const mobileClaims=data.other.filter(r=>isCategory(r.category,"mobile")&&eligibilityDate(r.claim_date));
  const mobileLast=mobileClaims.map(r=>eligibilityDate(r.claim_date)).sort((a,b)=>b-a)[0]||null;
  const mobileSource=sourceEligibility.find(r=>isCategory(r.category,"mobile"))||{};
  const mobileNext=mobileLast?addEligibilityYears(mobileLast,2):eligibilityDate(mobileSource.next_eligible_date);
  const mobileEligible=claimNumber(mobileSource.eligible_amount);
  const mobileUsed=mobileClaims.reduce((n,r)=>n+claimNumber(r.reimbursed_amount),0);
  const today=new Date();today.setHours(0,0,0,0);
  const blockFor=(baseYear)=>{let startYear=baseYear;if(today.getFullYear()>=baseYear)startYear=baseYear+Math.floor((today.getFullYear()-baseYear)/4)*4;return {start:new Date(startYear,0,1),end:new Date(startYear+3,11,31),next:new Date(startYear+4,0,1)};};
  const spectaclesBlock=blockFor(2023),briefcaseBlock=blockFor(2026);
  const claimsInBlock=(kind,block)=>data.other.filter(r=>isCategory(r.category,kind)).filter(r=>{const d=eligibilityDate(r.claim_date);return d&&d>=block.start&&d<=block.end;});
  const blockRow=(kind,block,eligible)=>{const rows=claimsInBlock(kind,block);const dates=rows.map(r=>eligibilityDate(r.claim_date)).filter(Boolean).sort((a,b)=>b-a);const used=rows.reduce((n,r)=>n+claimNumber(r.reimbursed_amount),0);return {category:kind==="spectacles"?"Spectacles":"Briefcase",last:dates[0]||null,next:block.next,eligible, balance:Math.max(0,eligible-used)};};
  const spectaclesRow=blockRow("spectacles",spectaclesBlock,32000);
  const briefcaseSource=sourceEligibility.find(r=>isCategory(r.category,"briefcase"))||{};
  const briefcaseRow=blockRow("briefcase",briefcaseBlock,claimNumber(briefcaseSource.eligible_amount));
  const dynamicRows=[
    {category:"Mobile Handset",last:mobileLast,next:mobileNext,eligible:mobileEligible,balance:Math.max(0,mobileEligible-mobileUsed)},
    spectaclesRow,briefcaseRow
  ];
  const specialKeys=["mobilehandset","spectacles","briefcase"];
  const remainingRows=sourceEligibility.filter(r=>!specialKeys.some(k=>keyEligibility(r.category).includes(k)));
  const eligibilityRows=[...dynamicRows,...remainingRows.map(r=>({category:r.category||"—",last:eligibilityDate(r.last_claimed_date),next:eligibilityDate(r.next_eligible_date),eligible:claimNumber(r.eligible_amount),balance:claimNumber(r.balance_amount)}))];
  document.querySelector("#claim-eligibility-rows").innerHTML=eligibilityRows.length?eligibilityRows.map(r=>{const days=r.next?Math.max(0,Math.ceil((r.next-today)/86400000)):null;return "<tr><td data-label=\"Category\">"+escapeHTML(r.category)+"</td><td data-label=\"Last claimed\">"+escapeHTML(fmtEligibilityDate(r.last))+"</td><td data-label=\"Next eligible\">"+escapeHTML(fmtEligibilityDate(r.next))+"</td><td data-label=\"Eligible amount\">"+tableMoney(r.eligible)+"</td><td data-label=\"Balance\">"+tableMoney(r.balance)+"</td><td data-label=\"Days remaining\">"+(days===null?"":tableNumber(days))+"</td></tr>";}).join(""):'<tr><td colspan="6" class="empty">No eligibility records.</td></tr>';
  document.querySelector("#ppe-count").textContent=data.ppe.length+" records";
  document.querySelector("#ppe-records-rows").innerHTML=data.ppe.length?data.ppe.map(r=>"<tr><td>"+escapeHTML(r.category||"—")+"</td><td>"+escapeHTML(r.item||"—")+"</td><td>"+escapeHTML(r.year||"Not Recorded")+"</td><td>"+escapeHTML(claimDateDisplay(r.record_date))+"</td></tr>").join(""):'<tr><td colspan="4" class="empty">No PPE records.</td></tr>';
  const coupons=data.coupons.filter(r=>nonReimbursementFYMatch(r,fy));
  document.querySelector("#gift-coupons-count").textContent=coupons.length+" records";
  document.querySelector("#gift-coupons-rows").innerHTML=coupons.length?coupons.map(r=>"<tr><td>"+escapeHTML(claimDateDisplay(r.date))+"</td><td>"+escapeHTML(r.occasion||"—")+"</td><td>"+escapeHTML(r.shop_or_issuer||"—")+"</td><td>"+tableMoney(r.amount)+"</td><td>"+escapeHTML(r.financial_year||"—")+"</td></tr>").join(""):'<tr><td colspan="5" class="empty">No Gift Coupon records for this financial year.</td></tr>';
  const gifts=data.gifts.filter(r=>nonReimbursementFYMatch(r,fy));
  document.querySelector("#non-cash-gifts-count").textContent=gifts.length+" records";
  document.querySelector("#non-cash-gifts-rows").innerHTML=gifts.length?gifts.map(r=>"<tr><td>"+escapeHTML(claimDateDisplay(r.date))+"</td><td>"+escapeHTML(r.occasion||"—")+"</td><td>"+escapeHTML(r.gift||"—")+"</td><td>"+escapeHTML(r.financial_year||"—")+"</td></tr>").join(""):'<tr><td colspan="4" class="empty">No non-cash Gift records for this financial year.</td></tr>';
  document.querySelector("#claims-status").textContent=(medical.length+other.length)+" reimbursement claims · "+data.ppe.length+" PPE · "+(coupons.length+gifts.length)+" gifts";
}
async function loadClaimsData(){
  const status=document.querySelector("#claims-status");
  try{
    const [medical,other,eligibility,ppe,coupons,gifts]=await Promise.all([loadR2CSV("medical_claims"),loadR2CSV("other_claims"),loadR2CSV("claim_eligibility"),loadR2CSV("ppe_records"),loadR2CSV("gift_coupons"),loadR2CSV("non_cash_gifts")]);
    window.__claimsR2Data={medical,other,eligibility,ppe,coupons,gifts};
    if(window.__benefitsR2Data) renderBenefits(window.__benefitsR2Data,document.querySelector("#fy-select").value);
    if(window.__benefitsR2Data) renderBenefits(window.__benefitsR2Data,document.querySelector("#fy-select").value);
    const select=document.querySelector("#claims-fy-select");
    const years=[...new Set([...medical,...other].map(claimRecordFY).filter(y=>y!=="Pending").concat([...coupons,...gifts].map(r=>r.financial_year).filter(Boolean)))].sort().reverse();
    select.innerHTML='<option value="ALL">All financial years</option>'+years.map(y=>'<option value="'+escapeHTML(y)+'">'+escapeHTML(y)+'</option>').join("")+'<option value="Pending">Pending reimbursement date</option>';
    select.value="ALL";renderClaims(window.__claimsR2Data,select.value);
    select.addEventListener("change",()=>renderClaims(window.__claimsR2Data,select.value));
  }catch(error){console.error("Claims R2 load failed",error);status.textContent="Could not load Claims: "+error.message;for(const id of ["claims-category-summary","medical-claims-rows","other-claims-rows","claim-eligibility-rows","ppe-records-rows","gift-coupons-rows","non-cash-gifts-rows"])document.querySelector("#"+id).innerHTML='<tr><td colspan="7" class="empty">Claims data unavailable. Check R2 object names and Worker allowlist.</td></tr>';}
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
    </tr>`).join("") : '<tr><td colspan="2" class="empty">No source values for this financial year.</td></tr>';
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


const ATTENDANCE_MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const SHIFT_ALLOWANCE = {A:100,B:100,C:175,AB:200,BC:275,AC:275};
const LEAVE_CODES = ["CL","EL","HPL","COL","SCL","CO","RH"];
const LEAVE_NAMES = {CL:"Casual Leave",EL:"Earned Leave",HPL:"Half Pay Leave",COL:"Commuted Leave",SCL:"Special Casual Leave",CO:"Compensatory Off",RH:"Restricted Holiday"};
let attendanceByYear = {};
function isoDateLocal(year,month,day){return `${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;}
function normalizeAttendanceCode(code){ return String(code||"").trim().toUpperCase()==="C.OFF" ? "CO" : String(code||"").trim().toUpperCase(); }
function attendanceCodeClass(code){
  if(["A","AB","AC"].includes(code)) return "shift-A";
  if(["B","BC"].includes(code)) return "shift-B";
  if(code==="C") return "shift-C";
  if(LEAVE_CODES.includes(code)) return "shift-leave";
  return "shift-other";
}
function attendanceCodeLabel(code){
  const names={A:"A Shift",B:"B Shift",C:"C Shift",AB:"A + B",BC:"B + C",AC:"A + C",G:"General",T:"Training",TR:"Tour",GH:"General Holiday",REST:"Rest",OFF:"Off",CL:"Casual Leave",EL:"Earned Leave",HPL:"Half Pay Leave",COL:"Commuted Leave",SCL:"Special Casual Leave",CO:"Compensatory Off",RH:"Restricted Holiday"};
  return names[code] || code || "Not recorded";
}
function attendanceShortCode(code){
  if(code==="REST") return "R";
  if(code==="OFF") return "O";
  if(LEAVE_CODES.includes(code)) return "L";
  return code || "—";
}
function leaveAccrual(code, month){
  if(code==="EL" && (month===1 || month===7)) return 15;
  if(code==="HPL" && month===8) return 20;
  if(code==="RH" && month===1) return 2;
  if(code==="CL" && month===1) return 15;
  return 0;
}
function leaveLapse(code, month){
  if(month!==12) return 0;
  if(code==="RH") return 2;
  if(code==="CL") return 15;
  return 0;
}
function getYearRecords(year){return attendanceByYear[year] || [];}
function getDailyRecords(year){return getYearRecords(year).filter(r=>r.record_type==="ATTENDANCE");}
function getLeaveRecords(year,monthKey){return getYearRecords(year).filter(r=>r.record_type==="LEAVE_BALANCE" && r.month===monthKey);}
function getAllowanceForCode(code){return SHIFT_ALLOWANCE[code] || 0;}
function allowanceForCycle(year,month){
  const end=new Date(year,month-1,20);
  const start=new Date(year,month-2,21);
  let amount=0,count=0,missing=[];
  for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)){
    const y=d.getFullYear(),date=isoDateLocal(y,d.getMonth()+1,d.getDate());
    const rows=getDailyRecords(y);
    if(!attendanceByYear[y]){missing.push(y);continue;}
    const record=rows.find(r=>r.date===date);
    if(!record) continue;
    const value=getAllowanceForCode(normalizeAttendanceCode(record.attendance_code));
    if(value){amount+=value;count++;}
  }
  return {amount,count,missing:[...new Set(missing)]};
}
function renderAttendance(year,month){
  const monthKey=`${year}-${String(month).padStart(2,"0")}`;
  const daily=getDailyRecords(year).filter(r=>r.month===monthKey);
  const byDate=new Map(daily.map(r=>[r.date,normalizeAttendanceCode(r.attendance_code)]));
  const first=new Date(year,month-1,1),days=new Date(year,month,0).getDate();
  const offset=(first.getDay()+6)%7;
  const weekdays=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
  let cells=weekdays.map(d=>`<div class="calendar-weekday">${d}</div>`).join("");
  for(let i=0;i<offset;i++) cells+='<div class="calendar-empty"></div>';
  for(let day=1;day<=days;day++){
    const date=isoDateLocal(year,month,day),code=byDate.get(date)||"";
    const cls=code?attendanceCodeClass(code):"shift-unrecorded";
    cells+=`<div class="calendar-day ${cls}"><span class="calendar-date">${day}</span><span class="calendar-code-badge ${cls}">${escapeHTML(attendanceShortCode(code))}</span></div>`;
  }
  document.querySelector("#attendance-calendar").innerHTML=`<div class="calendar-grid">${cells}</div>`;
  const counts={}; for(const code of byDate.values()) if(code) counts[code]=(counts[code]||0)+1;
  const shiftRows=["A","B","C","AB","BC","AC"];
  const summaryCodes=[...shiftRows.filter(code=>(counts[code]||0)>0),...Object.keys(counts).filter(code=>!shiftRows.includes(code) && counts[code]>0).sort()];
  document.querySelector("#attendance-shift-summary").innerHTML=summaryCodes.length?summaryCodes.map(code=>{
    const allowance=SHIFT_ALLOWANCE[code]||0;
    return `<tr><td><strong>${escapeHTML(code)}</strong></td><td>${counts[code]}</td><td>${allowance?tableMoney(counts[code]*allowance):""}</td></tr>`;
  }).join(""):'<tr><td colspan="3" class="empty">No attendance codes recorded for this month.</td></tr>';
  const cycle=allowanceForCycle(year,month);
  document.querySelector("#attendance-allowance").textContent=money(cycle.amount);
  document.querySelector("#allowance-shift-count").textContent=String(cycle.count);
  document.querySelector("#allowance-cycle-label").textContent=`21-${String(month===1?12:month-1).padStart(2,"0")}-${month===1?year-1:year} to 20-${String(month).padStart(2,"0")}-${year}`;
  document.querySelector("#attendance-leave-count").textContent=String(Object.entries(counts).filter(([c])=>LEAVE_CODES.includes(c)).reduce((n,[,v])=>n+v,0));
  const leaveRows=getLeaveRecords(year,monthKey);
  const leaveOrder=["CL","RH","CO","HPL","EL","SCL"];
  const leaveGroups=Object.fromEntries(leaveOrder.map(code=>[code,[]]));
  for(const row of leaveRows){
    const code=String(row.leave_code||"").trim().toUpperCase();
    // COL has no separate balance: it is charged at two HPL days per COL day.
    if(code==="COL"||code==="HPL/COL") continue;
    if(leaveGroups[code]) leaveGroups[code].push(row);
  }
  const leaveValue=(row,key)=>row[key]===""?0:Number(row[key]||0);
  const leaveDisplay=value=>Number.isInteger(value)?String(value):value.toFixed(1);
  const leaveHTML=leaveOrder.map(code=>{
    const group=leaveGroups[code];
    const opening=group.reduce((n,r)=>n+leaveValue(r,"opening_balance"),0);
    const generated=group.reduce((n,r)=>{
      const source=r.generated===""?leaveAccrual(code,month):Number(r.generated);
      return n+source;
    },0);
    const lapsed=group.reduce((n,r)=>{
      const source=r.lapsed===""?leaveLapse(code,month):Number(r.lapsed);
      return n+source;
    },0);
    const closing=group.reduce((n,r)=>n+leaveValue(r,"closing_balance"),0);
    const consumed=code==="HPL"?(counts.HPL||0)+2*(counts.COL||0)
      :(code==="CO"?(counts.CO||0)+(counts["C.OFF"]||0):(counts[code]||0));
    const expected=opening+generated-lapsed-consumed;
    const hasClosing=group.some(r=>r.closing_balance!=="");
    const ok=!hasClosing?null:Math.abs(expected-closing)<0.011;
    const name=LEAVE_NAMES[code]||code;
    return `<tr><td><strong>${escapeHTML(code)}</strong></td><td>${tableNumber(opening)}</td><td>${tableNumber(generated)}</td><td>${tableNumber(lapsed)}</td><td>${tableNumber(consumed)}</td><td>${tableNumber(closing)}</td></tr>`;
  }).join("");
  document.querySelector("#attendance-leave-summary").innerHTML=leaveHTML;


  document.querySelector("#attendance-status").textContent=`${daily.length} daily records · ${year}`;
}
function recordDate(value){
  const raw=String(value||"").trim();
  let m=raw.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if(m) return new Date(Number(m[3]),Number(m[2])-1,Number(m[1]));
  m=raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(m) return new Date(Number(m[1]),Number(m[2])-1,Number(m[3]));
  return null;
}
function recordFinancialYear(value){
  const d=recordDate(value);
  if(!d||Number.isNaN(d.getTime())) return "";
  const start=d.getMonth()>=3?d.getFullYear():d.getFullYear()-1;
  return String(start)+"-"+String(start+1).slice(-2);
}
function renderRegularizationData(data,fy){
  const late=data.late.filter(r=>recordFinancialYear(r.date)===fy);
  const records=data.records.filter(r=>recordFinancialYear(r.date)===fy);
  const lateSorted=[...late].sort((a,b)=>(recordDate(b.date)||0)-(recordDate(a.date)||0));
  const recordsSorted=[...records].sort((a,b)=>(recordDate(b.date)||0)-(recordDate(a.date)||0));
  const lateCount=late.filter(r=>String(r.in_out||"").trim().toLowerCase()==="in late").length;
  const earlyCount=late.filter(r=>String(r.in_out||"").trim().toLowerCase()==="out early").length;
  document.querySelector("#late-arrival-count").textContent=String(lateCount);
  document.querySelector("#early-exit-count").textContent=String(earlyCount);
  document.querySelector("#regularization-count").textContent=String(records.length);
  document.querySelector("#late-punch-count").textContent=late.length+" records";
  document.querySelector("#attendance-regularization-count").textContent=records.length+" records";
  document.querySelector("#late-punch-rows").innerHTML=lateSorted.length?lateSorted.map(r=>"<tr><td>"+escapeHTML(r.date||"—")+"</td><td>"+escapeHTML(r.shift||"—")+"</td><td>"+escapeHTML(r.in_out||"—")+"</td></tr>").join(""):'<tr><td colspan="3" class="empty">No late punch or early exit records for FY '+escapeHTML(fy)+'.</td></tr>';
  document.querySelector("#attendance-regularization-rows").innerHTML=recordsSorted.length?recordsSorted.map(r=>"<tr><td>"+escapeHTML(r.date||"—")+"</td><td>"+escapeHTML(r.reason||"—")+"</td><td>"+escapeHTML(r.status||"—")+"</td></tr>").join(""):'<tr><td colspan="3" class="empty">No attendance regularization records for FY '+escapeHTML(fy)+'.</td></tr>';
  document.querySelector("#regularization-status").textContent=late.length+" punch records · "+records.length+" requests · FY "+fy;
}
async function loadRegularizationData(){
  const status=document.querySelector("#regularization-status");
  try{
    const [late,records]=await Promise.all([loadR2CSV("late_punch_records"),loadR2CSV("attendance_regularization_records")]);
    window.__regularizationR2Data={late,records};
    const fySelect=document.querySelector("#fy-select");
    renderRegularizationData(window.__regularizationR2Data,fySelect.value);
    fySelect.addEventListener("change",()=>renderRegularizationData(window.__regularizationR2Data,fySelect.value));
  }catch(error){
    console.error("Punch R2 load failed",error);
    status.textContent="Could not load Punch: "+error.message;
    document.querySelector("#late-punch-rows").innerHTML='<tr><td colspan="4" class="empty">Late punch data unavailable. Check Access and Worker allowlist.</td></tr>';
    document.querySelector("#attendance-regularization-rows").innerHTML='<tr><td colspan="4" class="empty">Regularization data unavailable. Check Access and Worker allowlist.</td></tr>';
  }
}

async function loadAttendanceData(){
  const status=document.querySelector("#attendance-status");
  try{
    const years=[2024,2025,2026];
    const loaded=await Promise.all(years.map(async year=>[year,await loadR2CSV(`attendance_${year}`)]));
    attendanceByYear=Object.fromEntries(loaded);
    const yearSelect=document.querySelector("#attendance-year");
    const monthSelect=document.querySelector("#attendance-month");
    monthSelect.innerHTML=ATTENDANCE_MONTHS.map((m,i)=>`<option value="${i+1}">${m}</option>`).join("");
    yearSelect.addEventListener("change",()=>renderAttendance(Number(yearSelect.value),Number(monthSelect.value)));
    monthSelect.addEventListener("change",()=>renderAttendance(Number(yearSelect.value),Number(monthSelect.value)));
    yearSelect.value="2026"; monthSelect.value="12";
    renderAttendance(2026,12);
  }catch(error){
    console.error("Attendance R2 load failed",error);
    status.textContent=`Attendance records unavailable: ${error.message}`;
    document.querySelector("#attendance-calendar").innerHTML='<div class="empty">Could not load attendance records. Check the Worker file allowlist and Cloudflare Access.</div>';
  }
}


function renderCTCFromInputs(inputRows,config,fy,latestMonth){
  const model=calculateInputMonth(inputRows,config,fy,latestMonth);
  const basic=model.basic,basicScale=model.basicScale,da=model.da,base=basic+da,mode=model.mode;
  const rows=[
    ["Basic","Basic Scale less HPL Current",basic],["DA","Effective DA rate on Basic Scale",da],["NE Allowance","10% of Basic Scale",basicScale*.10],
    ["HRA",mode==="HRA"?"9% of Basic Scale":"Not applicable in Lease mode",mode==="HRA"?basicScale*.09:0],
    ["HRR",mode==="HRA"?"2.5% of Basic Scale":"Not applicable in Lease mode",mode==="HRA"?basicScale*.025:0],
    ["Lease","0 in source CTC workbook",0],["Cafeteria Allowance","35% of Basic Scale",basicScale*.35],["CMER","90 litres × ₹100 per litre",9000],
    ["Shift Allowance","Latest monthly input",inputValue(Object.fromEntries(inputRows.filter(r=>r.financial_year===fy&&r.month===latestMonth).map(r=>[r.component,r.amount])),["Shift Allowance"])],
    ["C Off Encashment","Latest monthly input",inputValue(Object.fromEntries(inputRows.filter(r=>r.financial_year===fy&&r.month===latestMonth).map(r=>[r.component,r.amount])),["C Off Encashment"])],
    ["PF Contribution by Employer","12% of Basic + DA",base*.12],["Performance Related Pay","₹2,00,000 per year",200000/12],
    ["Telephone Bill Reimbursement","₹12,000 per year",12000/12],["Spectacle Reimbursement","₹32,000 per 4 years",32000/48],
    ["Briefcase Reimbursement","₹2,500 per 4 years",2500/48],["Mobile Handset Reimbursement","₹18,000 per 2 years",18000/24],
    ["Light Refreshment Reimbursement","₹5,000 per year",5000/12],["Out of Pocket Expenditure","Latest monthly input",inputValue(Object.fromEntries(inputRows.filter(r=>r.financial_year===fy&&r.month===latestMonth).map(r=>[r.component,r.amount])),["Out of Pocket"])],
    ["EL Encashment","30 days × (Basic + DA) ÷ 360",base*30/360],["Defined Contribution Pension Scheme","4% of Basic + DA",base*.04],
    ["Post Retirement Medical Scheme","2% of Basic + DA",base*.02]
  ];
  const total=rows.reduce((sum,row)=>sum+row[2],0),fmt=n=>"₹"+Math.round(n).toLocaleString("en-IN"),fmtCell=n=>Number(n)===0?"":fmt(n);
  document.querySelector("#ctc-basic").textContent=fmt(basic);document.querySelector("#ctc-basic-month").textContent=monthLabel(latestMonth);
  document.querySelector("#ctc-monthly-total").textContent=fmt(total);document.querySelector("#ctc-annual-total").textContent=fmt(total*12);
  document.querySelector("#ctc-status").textContent="Based on "+monthLabel(latestMonth)+" calculated salary inputs · "+mode+" mode";
  document.querySelector("#ctc-rows").innerHTML=rows.map(row=>'<tr><th scope="row">'+escapeHTML(row[0])+'</th><td>'+escapeHTML(row[1])+'</td><td>'+fmtCell(row[2])+'</td><td>'+fmtCell(row[2]*12)+'</td></tr>').join("")+'<tr class="ctc-total-row"><th colspan="2">Total quantified CTC</th><td>'+fmt(total)+'</td><td>'+fmt(total*12)+'</td></tr><tr><th scope="row">Medical Reimbursement</th><td>Unlimited per year</td><td colspan="2">Not quantified</td></tr>';
}

function renderCTC(earnings, accommodationRows) {
  const basicRows=earnings.filter(r=>['basic','basic scale'].includes(String(r.component||'').trim().toLowerCase()) && Number.isFinite(Number(r.amount)) && Number(r.amount)>0 && /^\d{4}-\d{2}$/.test(String(r.month||''))).sort((a,b)=>a.month.localeCompare(b.month)||(['basic','basic scale'].indexOf(String(a.component||'').trim().toLowerCase())-['basic','basic scale'].indexOf(String(b.component||'').trim().toLowerCase())));
  if(!basicRows.length){document.querySelector('#ctc-status').textContent='No Basic value found in payslip records.';document.querySelector('#ctc-rows').innerHTML='<tr><td colspan="4" class="empty">A Basic component is not available in the loaded payslip data.</td></tr>';return;}
  const latest=basicRows[basicRows.length-1], basic=Number(latest.amount);
  const monthEarnings=earnings.filter(r=>r.month===latest.month);
  const daRow=monthEarnings.find(r=>String(r.component||'').trim().toLowerCase()==='da');
  const da=daRow?Number(daRow.amount)||0:0, daRate=basic?da/basic:0;
  const monthDate=new Date(Number(latest.month.slice(0,4)),Number(latest.month.slice(5,7))-1,1);
  const modeRow=accommodationRows.filter(r=>{const d=parseDate(r.Effective_From);return d&&d<=monthDate;}).sort((a,b)=>parseDate(a.Effective_From)-parseDate(b.Effective_From)).at(-1);
  const mode=String(modeRow?.Mode||'LEASE').toUpperCase(), base=basic+da;
  const rows=[
    ['Basic','Latest payslip',basic],['DA',(daRate*100).toFixed(2)+'% of Basic',da],['NE Allowance','10% of Basic',basic*.10],
    ['HRA',mode==='HRA'?'9% of Basic':'Not applicable in Lease mode',mode==='HRA'?basic*.09:0],
    ['HRR',mode==='HRA'?'2.5% of Basic':'Not applicable in Lease mode',mode==='HRA'?basic*.025:0],
    ['Lease','0 in source CTC workbook',0],['Cafeteria Allowance','35% of Basic',basic*.35],['CMER','90 litres × ₹100 per litre',9000],
    ['Shift Allowance','Workbook monthly estimate',2700],['C Off Encashment','26 days × (Basic + DA) ÷ 360',base*26/360],
    ['PF Contribution by Employer','12% of Basic + DA',base*.12],['Performance Related Pay','₹2,00,000 per year',200000/12],
    ['Telephone Bill Reimbursement','₹12,000 per year',12000/12],['Spectacle Reimbursement','₹32,000 per 4 years',32000/48],
    ['Briefcase Reimbursement','₹2,500 per 4 years',2500/48],['Mobile Handset Reimbursement','₹18,000 per 2 years',18000/24],
    ['Light Refreshment Reimbursement','₹5,000 per year',5000/12],['Out of Pocket Expenditure','₹4,000 per month (maximum)',4000],
    ['EL Encashment','30 days × (Basic + DA) ÷ 360',base*30/360],['Defined Contribution Pension Scheme','4% of Basic + DA',base*.04],
    ['Post Retirement Medical Scheme','2% of Basic + DA',base*.02]
  ];
  const total=rows.reduce((sum,row)=>sum+row[2],0), fmt=n=>'₹'+Math.round(n).toLocaleString('en-IN');
  document.querySelector('#ctc-basic').textContent=fmt(basic);document.querySelector('#ctc-basic-month').textContent=monthLabel(latest.month);
  document.querySelector('#ctc-monthly-total').textContent=fmt(total);document.querySelector('#ctc-annual-total').textContent=fmt(total*12);
  document.querySelector('#ctc-status').textContent='Based on '+monthLabel(latest.month)+' payslip · '+mode+' mode';
  document.querySelector('#ctc-rows').innerHTML=rows.map(row=>'<tr><th scope="row">'+escapeHTML(row[0])+'</th><td>'+escapeHTML(row[1])+'</td><td>'+fmt(row[2])+'</td><td>'+fmt(row[2]*12)+'</td></tr>').join('')+'<tr class="ctc-total-row"><th colspan="2">Total quantified CTC</th><td>'+fmt(total)+'</td><td>'+fmt(total*12)+'</td></tr><tr><th scope="row">Medical Reimbursement</th><td>Unlimited per year</td><td colspan="2">Not quantified</td></tr>';
}


let ecoRecords = [];
function ecoStatus(record){
  if(String(record.avail_date||"").trim().toUpperCase()==="NA") return "Encashed";
  if(String(record.avail_date||"").trim()) return "Availed";
  return "Pending";
}
function ecoMoney(value){
  if(value===""||value==null||!Number.isFinite(Number(value))) return "—";
  return "₹"+Number(value).toLocaleString("en-IN",{maximumFractionDigits:2});
}
function ecoYear(record){
  if(String(record.year||"").trim()) return String(record.year).trim();
  const m=String(record.gen_date||"").match(/^(\\d{2})-(\\d{2})-(\\d{4})$/);
  return m?m[3]:"";
}
function renderEco(){
  const counts={Pending:0,Availed:0,Encashed:0};
  ecoRecords.forEach(r=>counts[ecoStatus(r)]++);
  document.querySelector("#eco-total").textContent=ecoRecords.length;
  document.querySelector("#eco-availed").textContent=counts.Availed;
  document.querySelector("#eco-encashed").textContent=counts.Encashed;
  document.querySelector("#eco-pending").textContent=counts.Pending;
  const yearSelect=document.querySelector("#eco-year-filter"), oldYear=yearSelect.value;
  const years=[...new Set(ecoRecords.map(ecoYear).filter(Boolean))].sort((a,b)=>Number(b)-Number(a));
  yearSelect.innerHTML='<option value="ALL">All years</option>'+years.map(y=>'<option value="'+escapeHTML(y)+'">'+escapeHTML(y)+'</option>').join("");
  if(years.includes(oldYear)) yearSelect.value=oldYear;
  const q=document.querySelector("#eco-search").value.trim().toLowerCase();
  const year=yearSelect.value, status=document.querySelector("#eco-status-filter").value;
  const filtered=ecoRecords.filter(r=>(year==="ALL"||ecoYear(r)===year)&&(status==="ALL"||ecoStatus(r)===status)&&(!q||[r.sl_no,r.gen_date,r.avail_date,r.occasion,ecoYear(r),r.applied,r.approved,r.avail_encash,r.amount,r.total_value,r.credited,r.encashed_in,ecoStatus(r)].join(" ").toLowerCase().includes(q)));
  filtered.sort((a,b)=>Number(b.sl_no||0)-Number(a.sl_no||0));
  document.querySelector("#eco-rows").innerHTML=filtered.length?filtered.map(r=>'<tr><td>'+escapeHTML(r.sl_no||"—")+'</td><td>'+escapeHTML(r.gen_date||"—")+'</td><td>'+escapeHTML(r.occasion||"—")+'</td><td><span class="eco-status-pill eco-'+ecoStatus(r).toLowerCase()+'">'+ecoStatus(r)+'</span></td><td>'+escapeHTML(r.applied||"—")+'</td><td>'+escapeHTML(r.approved||"—")+'</td><td>'+ecoMoney(r.amount)+'</td><td>'+ecoMoney(r.total_value)+'</td><td>'+escapeHTML(r.credited||"—")+'</td><td>'+escapeHTML(r.encashed_in||"—")+'</td></tr>').join(""):'<tr><td colspan="10" class="empty">No matching ECO records.</td></tr>';
}
async function initEcoModule(){
  const status=document.querySelector("#eco-status");
  document.querySelector("#eco-search").addEventListener("input",renderEco);
  document.querySelector("#eco-year-filter").addEventListener("change",renderEco);
  document.querySelector("#eco-status-filter").addEventListener("change",renderEco);
  try{
    ecoRecords=await loadR2CSV("eco_records");
    renderEco();
    status.textContent=ecoRecords.length+" records · R2 connected · read only";
  }catch(error){
    status.textContent="Could not load ECO: "+error.message;
    document.querySelector("#eco-rows").innerHTML='<tr><td colspan="10" class="empty">ECO records unavailable. Check Cloudflare Access and Worker configuration.</td></tr>';
  }
}

async function init() {
  const fySelect=document.querySelector("#fy-select");
  FY_LIST.forEach(fy=>{const option=document.createElement("option");option.value=fy;option.textContent=`FY ${fy}`;fySelect.append(option);});
  const now=new Date(); const currentFY=now.getMonth()>=3?now.getFullYear():now.getFullYear()-1; fySelect.value=String(currentFY)+"-"+String(currentFY+1).slice(-2);
  document.querySelectorAll(".tab, [data-tab-nav]").forEach(button=>button.addEventListener("click",event=>{
    if (button.matches("[data-tab-nav]")) event.preventDefault();
    const tab=button.dataset.tab || button.dataset.tabNav;
    document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.dataset.tab===tab));
    document.querySelectorAll(".nav-item").forEach(x=>x.classList.toggle("active",x.dataset.tabNav===tab || (!x.dataset.tabNav && tab==="salary" && x.getAttribute("href")==="#payslips")));
    document.querySelectorAll(".panel").forEach(x=>x.classList.toggle("active",x.id===`panel-${tab}`));
    document.body.classList.toggle("page-attendance",tab==="attendance");
    const activeButton=document.querySelector(`.bottom-nav [data-tab="${tab}"]`);
    if(activeButton){
      document.querySelector("#page-title").textContent=activeButton.dataset.pageTitle;
      document.querySelector("#page-subtitle").textContent=activeButton.dataset.pageSubtitle;
    }
  }));
  // Start independent data modules before waiting for salary configuration.
  initEcoModule();
  loadAttendanceData();
  loadRegularizationData();
  loadClaimsData();

  // Load configuration independently so one failed CSV cannot stop every dashboard module.
  const configNames=["da_rate","allowance_rates","deduction_rates","fixed_deduction_rates","accommodation"];
  const configResults=await Promise.allSettled(configNames.map(name=>loadR2CSV(name)));
  const configErrors=[];
  const configValues=configResults.map((result,index)=>{
    if(result.status==="fulfilled") return result.value;
    const message=result.reason?.message||String(result.reason||"Unknown error");
    configErrors.push(configNames[index]+": "+message);
    console.error("Configuration R2 load failed:",configNames[index],result.reason);
    return [];
  });
  const [da,allowances,deductions,fixedDeductions,modeRows]=configValues;
  window.__configLoadErrors=configErrors;
  renderRateSummary(da,allowances,deductions,fixedDeductions);
  if(configErrors.length){
    document.querySelector("#rate-summary").insertAdjacentHTML("beforeend",
      '<p class="empty">Some configuration files could not be loaded: '+escapeHTML(configErrors.join("; "))+'</p>');
  }
  const sampleDate = new Date(2026,0,1);
  const mode = modeRows.filter(r=>{const d=parseDate(r.Effective_From);return d&&d<=sampleDate;}).sort((a,b)=>parseDate(a.Effective_From)-parseDate(b.Effective_From)).at(-1);
  if(mode) document.querySelector("#accommodation-mode").textContent=mode.Mode;
  window.__accommodationRows=modeRows;

  const status=document.querySelector("#salary-data-status");
  try {
    status.textContent="Authenticating and loading private salary records…";
    const salaryFiles = await Promise.all([
      loadR2CSV("salary_records_2023_24"),
      loadR2CSV("salary_records_2024_25"),
      loadR2CSV("salary_records_2025_26"),
      loadR2CSV("salary_records_2026_27")
    ]);
    const salaryRecords = salaryFiles.flat();
    // Arrear CSV is optional until the user uploads it to R2.
    let arrearRecords=[];
    try {
      arrearRecords=await loadR2CSV("arrear_salary_records");
    } catch(error) {
      console.info("Arrear salary CSV is not available yet; continuing with normal payslips.",error.message);
    }
    const inputRows=salaryRecords.filter(r=>String(r.record_type||"").trim().toUpperCase()==="INPUT");
    if(inputRows.length&&configErrors.length) throw new Error("Salary inputs loaded, but required rate configuration is unavailable: "+configErrors.join("; "));
    const earnings = salaryRecords.filter(r=>String(r.record_type||"").trim().toUpperCase()==="EARNING")
      .map(r=>({financial_year:r.financial_year,month:r.month,component:r.component,amount:r.amount}));
    const deductionsData = salaryRecords.filter(r=>String(r.record_type||"").trim().toUpperCase()==="DEDUCTION")
      .map(r=>({financial_year:r.financial_year,month:r.month,component:r.component,amount:r.amount}));
    const summaryMap = new Map();
    for (const r of salaryRecords.filter(x=>String(x.record_type||"").trim().toUpperCase()==="SUMMARY")) {
      const key=r.financial_year+"|"+r.month;
      if(!summaryMap.has(key)) summaryMap.set(key,{financial_year:r.financial_year,month:r.month});
      summaryMap.get(key)[String(r.component||"").trim()] = r.amount;
    }
    const payroll = [...summaryMap.values()];
    if(!salaryRecords.length) throw new Error("The consolidated salary CSV is empty or has no readable records.");
    const config={da,allowances,deductions,fixed:fixedDeductions,accommodation:modeRows};
    window.__salaryR2Data={earnings,deductions:deductionsData,payroll,inputRows,config};
    const inputFYs=new Set(inputRows.map(r=>r.financial_year));
    const renderSelectedSalary=fy=>inputFYs.has(fy)?renderInputSalary(inputRows,config,fy,arrearRecords):renderSalary(earnings,deductionsData,payroll,fy);
    // CTC must use the latest completed/current month with an actual Basic Scale input,
    // never a future-dated placeholder row (for example, March 2027 in January).
    const validCTCMonths=[...new Map(inputRows
      .filter(r=>String(r.record_type||"").trim().toUpperCase()==="INPUT"&&monthWithinFYToDate(r.month,r.financial_year)&&normalizeComponent(r.component)==="basicscale"&&Number(r.amount)>0)
      .map(r=>[r.month,{month:r.month,fy:r.financial_year}])).values()].sort((a,b)=>a.month.localeCompare(b.month));
    const latestCTCRecord=validCTCMonths.at(-1);
    if(latestCTCRecord){
      renderCTCFromInputs(inputRows,config,latestCTCRecord.fy,latestCTCRecord.month);
    } else if(inputFYs.size){
      document.querySelector("#ctc-status").textContent="No current or completed month with a valid Basic Scale input was found.";
      document.querySelector("#ctc-rows").innerHTML='<tr><td colspan="4" class="empty">CTC cannot be calculated until a valid Basic Scale input is available.</td></tr>';
    } else renderCTC(earnings,modeRows);
    renderSelectedSalary(fySelect.value);
    fySelect.addEventListener("change",()=>renderSelectedSalary(fySelect.value));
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
      '<tr><td colspan="2" class="empty">Benefits data unavailable.</td></tr>';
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
      document.querySelector(`#${id}`).innerHTML = '<tr><td colspan="2" class="empty">Tax source records unavailable.</td></tr>';
    }
  }
}
document.addEventListener("DOMContentLoaded",init);
