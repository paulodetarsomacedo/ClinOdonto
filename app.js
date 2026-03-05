/* PlanoOdonto MVP
   - Heurística: regex + dicionários
   - Sem backend: tudo local no navegador
   - PDF via jsPDF
*/

const $ = (id) => document.getElementById(id);

const state = {
  extracted: null,
  odontogram: {}, // toothId -> {carie:boolean, restauracao:boolean, ausente:boolean}
  odoMode: "carie",
  imageDataUrl: null
};

// -------------------- UI HELPERS --------------------
function toast(msg){
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(()=> el.classList.remove("show"), 1800);
}

function showScreen(screenId){
  const screens = ["screenWelcome", "screenTabs", "screenPlan"];
  screens.forEach(id => {
    const el = $(id);
    const active = id === screenId;
    el.classList.toggle("screen-active", active);
    el.setAttribute("aria-hidden", active ? "false" : "true");
  });
  window.scrollTo({top:0, behavior:"smooth"});
}

function setActiveTab(tabKey){
  document.querySelectorAll(".tab").forEach(btn => {
    btn.classList.toggle("tab-active", btn.dataset.tab === tabKey);
  });
  const map = {
    anamnesis: "tab-anamnesis",
    physical: "tab-physical",
    complementary: "tab-complementary"
  };
  Object.values(map).forEach(id => {
    $(id).classList.remove("tabpanel-active");
  });
  $(map[tabKey]).classList.add("tabpanel-active");
}

function normalize(txt){
  return (txt || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function firstMatch(regex, text){
  const m = text.match(regex);
  return m ? m[1] : "";
}

function includesAny(hay, needles){
  return needles.some(n => hay.includes(n));
}

// -------------------- HEURISTIC EXTRACTION --------------------
function extractClinicalData(rawText){
  const text = rawText.trim();
  const t = normalize(text);

  // idade: "42 anos", "42a", "idade 42"
  const age =
    firstMatch(/(\d{1,3})\s*anos\b/i, text) ||
    firstMatch(/\bidade[:\s]*?(\d{1,3})\b/i, text) ||
    firstMatch(/\b(\d{1,3})\s*a\b/i, t);

  // sexo
  let sex = "";
  if (includesAny(t, ["sexo feminino", "feminino", "mulher", "paciente feminina"])) sex = "Feminino";
  if (includesAny(t, ["sexo masculino", "masculino", "homem", "paciente masculino"])) sex = "Masculino";
  if (!sex && includesAny(t, ["nao informado", "não informado"])) sex = "Outro/Não informado";

  // iniciais: "J.M.S." ou "JMS" ou "Paciente J.M.S."
  const initials =
    firstMatch(/\b([A-Z]\.[A-Z]\.[A-Z](?:\.)?)\b/, text) ||
    firstMatch(/\bpaciente\s+([A-Z]{2,5})\b/, text) ||
    "";

  // queixa principal: "queixa principal: ..."
  const chiefComplaint =
    firstMatch(/queixa principal[:\s-]+(.+?)(?:\.|\n|$)/i, text) ||
    firstMatch(/qp[:\s-]+(.+?)(?:\.|\n|$)/i, text) ||
    firstMatch(/relata[:\s-]+(.+?)(?:\.|\n|$)/i, text);

    // -------------------- HISTÓRIA MÉDICA (bullets) --------------------
  // A ideia aqui é: extrair tudo que for médico/sistêmico como itens de lista.
  const medItems = [];

  const addMed = (label) => {
    if (!label) return;
    if (!medItems.includes(label)) medItems.push(label);
  };

  // HAS / DM com negações
  const hasMention = includesAny(t, ["hipertens", "has", "pressao alta", "pressão alta"]);
  const hasNeg = includesAny(t, ["nega hipertens", "sem hipertens", "nao hipertens", "não hipertens", "nega has"]);
  if (hasNeg) addMed("Nega hipertensão");
  else if (hasMention) addMed("Hipertensão");

  const dmMention = includesAny(t, ["diabet", " dm", "dm1", "dm2", "glicemia alta"]);
  const dmNeg = includesAny(t, ["nega diabet", "sem diabet", "nao diabet", "não diabet", "nega dm"]);
  if (dmNeg) addMed("Nega diabetes");
  else if (dmMention) addMed("Diabetes");

  // Alergia (menciona ou nega)
  const allergyNeg = includesAny(t, ["nega alerg", "sem alerg", "nao alerg", "não alerg"]);
  const allergyYes = includesAny(t, ["alerg", "anafil"]);
  if (allergyNeg) addMed("Nega alergias");
  else if (allergyYes) addMed("Alergia (menciona)");

  // Gestação
  if (includesAny(t, ["gestante", "gravida", "grávida"])) addMed("Gestação (menciona)");

  // Tabagismo
  const smokeNeg = includesAny(t, ["nega tabag", "nao fumante", "não fumante"]);
  const smokeYes = includesAny(t, ["tabag", "fumante", "cigarro"]);
  if (smokeNeg) addMed("Nega tabagismo");
  else if (smokeYes) addMed("Tabagismo (menciona)");

  // Anticoagulantes
  const anticoagNeg = includesAny(t, ["nega anticoagul", "sem anticoagul"]);
  const anticoagYes = includesAny(t, [
    "anticoagul", "rivaroxabana", "apixabana", "varfarina", "marevan", "xarelto", "eliquis", "dabigatrana"
  ]);
  if (anticoagNeg) addMed("Nega uso de anticoagulantes");
  else if (anticoagYes) addMed("Uso de anticoagulante (menciona)");

  // Medicações: tenta capturar "uso de X" / "em uso de X" / "faz uso de X"
  const medUse = [];
  const rxMed = /(em uso de|faz uso de|uso de|toma|utiliza)\s+([A-Za-zÀ-ÿ0-9\s\-\.]{3,60})(?=,|\.|;|\n|$)/ig;
  let m;
  while ((m = rxMed.exec(text)) !== null) {
    const med = (m[2] || "").trim();
    if (med && med.length >= 3 && med.length <= 60) medUse.push(med);
    if (medUse.length >= 6) break; // limite de segurança
  }
  // Remove duplicados
  [...new Set(medUse)].forEach(med => addMed(`Medicação em uso: ${med}`));

  // PA e FC (se tiver, também são dados médicos)
  // (bp e hr são extraídos em outras linhas, mas podemos resumir no tópico)
  // Vamos adicionar depois que eles forem calculados.

  // Converte lista em bullets editáveis
  const medHistoryBullets = medItems.length ? medItems.map(x => `• ${x}`).join("\n") : "";

  // PA: "120/80", "PA 120x80", "pressão 120/80"
  const bp =
    firstMatch(/\b(?:pa|pressao arterial|pressão arterial|pressao|pressão)\s*[:\-]?\s*(\d{2,3}\s*[x\/]\s*\d{2,3})\b/i, text) ||
    firstMatch(/\b(\d{2,3}\s*[x\/]\s*\d{2,3})\s*(?:mmhg)?\b/i, text);

  // FC: "FC 78", "frequência cardíaca 78"
  const hr =
    firstMatch(/\b(?:fc|frequencia cardiaca|frequência cardiaca|frequencia cardíaca)\s*[:\-]?\s*(\d{2,3})\b/i, t);

  // HDA (muito simples): tenta pegar trecho após "história da doença atual" ou "hda"
  const hda =
    firstMatch(/hist[óo]ria da doen[çc]a atual[:\s-]+([\s\S]+?)(?:\n\n|hist[óo]ria buco|historia buco|$)/i, text) ||
    firstMatch(/\bhda[:\s-]+([\s\S]+?)(?:\n\n|hist[óo]ria buco|historia buco|$)/i, text) ||
    "";

  // História buco-dental
  const oralHistory =
    firstMatch(/hist[óo]ria buco[-\s]?dental[:\s-]+([\s\S]+?)(?:\n\n|$)/i, text) ||
    firstMatch(/historia buco[-\s]?dental[:\s-]+([\s\S]+?)(?:\n\n|$)/i, text) ||
    "";

  // Achados odontológicos: dicionário simples
  const findings = [];
  const addFinding = (label, keys) => { if (includesAny(t, keys)) findings.push(label); };

  addFinding("Cárie", ["carie", "cárie", "lesao cariosa", "lesão cariosa"]);
  addFinding("Gengivite", ["gengivite"]);
  addFinding("Sangramento gengival", ["sangramento gengival", "sangra", "sangramento"]);
  addFinding("Mobilidade dentária", ["mobilidade", "mobilidade dentaria", "mobilidade dentária"]);
  addFinding("Perda óssea", ["perda ossea", "perda óssea", "reabsor", "periodontite"]);
  addFinding("Dor", ["dor", "algia"]);
  addFinding("Edema", ["edema", "inchaco", "inchaço", "tumefacao", "tumefação"]);
  addFinding("Fístula", ["fistula", "fístula"]);
  addFinding("Halitose", ["halitose", "mau halito", "mau hálito"]);
  addFinding("Placa bacteriana", ["placa bacteriana", "biofilme"]);
  addFinding("Cálculo", ["calculo", "cálculo", "tartaro", "tártaro"]);

  // “Outros sistêmicos” bem básico
  const otherMed = [];
  const sysAdd = (label, keys) => { if (includesAny(t, keys)) otherMed.push(label); };
  sysAdd("Alergia (menciona)", ["alerg", "anafil"]);
  sysAdd("Uso de anticoagulante (menciona)", ["anticoagul", "rivaroxabana", "apixabana", "varfarina", "marevan", "xarelto", "eliquis"]);
  sysAdd("Gestação (menciona)", ["gestante", "gravida", "grávida"]);
  sysAdd("Tabagismo (menciona)", ["tabag", "fumante", "cigarro"]);
  sysAdd("Cardiopatia (menciona)", ["cardiop", "infarto", "stent", "angina", "arritm"]);

  return {
    originalText: text,
    initials,
    sex,
    age,
    chiefComplaint,
    
    hda,
    oralHistory,
    otherMedical: otherMed.join("; "),
    bp,
    hr,
    physicalFindingsText: findings.join(", "),
    medHistoryBullets
  };
}

// -------------------- FILL FORMS --------------------
function fillFromExtraction(ex){
  $("an_originalText").value = ex.originalText;

  $("an_initials").value = ex.initials || "";
  $("an_sex").value = ex.sex || "";
  $("an_age").value = ex.age || "";
  $("an_chiefComplaint").value = ex.chiefComplaint || "";
  $("an_medHistory").value = ex.medHistoryBullets || "";
  $("an_hda").value = ex.hda || "";
  $("an_oralHistory").value = ex.oralHistory || "";
  $("an_otherMedical").value = ex.otherMedical || "";

  $("ph_bp").value = ex.bp || "";
  $("ph_hr").value = ex.hr || "";
  $("ph_findings").value = ex.physicalFindingsText || "";
}

// -------------------- ODONTOGRAM --------------------
const upperTeethFDI = ["18","17","16","15","14","13","12","11","21","22","23","24","25","26","27","28"];
const lowerTeethFDI = ["48","47","46","45","44","43","42","41","31","32","33","34","35","36","37","38"];

function ensureTooth(toothId){
  if(!state.odontogram[toothId]){
    state.odontogram[toothId] = { carie:false, restauracao:false, ausente:false };
  }
  return state.odontogram[toothId];
}

function toothClass(t){
  const cls = [];
  if (t.ausente) cls.push("odo-ausente");
  else {
    if (t.carie) cls.push("odo-carie");
    if (t.restauracao) cls.push("odo-restauracao");
  }
  return cls.join(" ");
}

function renderOdontogram(){
  const upper = $("odo-upper");
  const lower = $("odo-lower");
  upper.innerHTML = "";
  lower.innerHTML = "";

  const makeTooth = (id) => {
    const st = ensureTooth(id);
    const div = document.createElement("div");
    div.className = `odo-tooth ${toothClass(st)}`;
    div.dataset.tooth = id;
    div.innerHTML = `<div>${id}</div><small>FDI</small>`;
    div.addEventListener("click", () => toggleTooth(id));
    return div;
  };

  upperTeethFDI.forEach(id => upper.appendChild(makeTooth(id)));
  lowerTeethFDI.forEach(id => lower.appendChild(makeTooth(id)));

  $("odo_summary").value = odontogramSummaryText();
}

function toggleTooth(toothId){
  const st = ensureTooth(toothId);

  if(state.odoMode === "limpar"){
    st.carie = false; st.restauracao = false; st.ausente = false;
  } else if(state.odoMode === "ausente"){
    st.ausente = !st.ausente;
    if(st.ausente){ st.carie = false; st.restauracao = false; }
  } else if(state.odoMode === "carie"){
    if(st.ausente) st.ausente = false;
    st.carie = !st.carie;
  } else if(state.odoMode === "restauracao"){
    if(st.ausente) st.ausente = false;
    st.restauracao = !st.restauracao;
  }

  renderOdontogram();
}

function odontogramSummaryText(){
  const caries = [];
  const rests = [];
  const missing = [];
  Object.entries(state.odontogram).forEach(([id, st])=>{
    if(st.ausente) missing.push(id);
    else{
      if(st.carie) caries.push(id);
      if(st.restauracao) rests.push(id);
    }
  });
  const lines = [];
  lines.push(`Cárie: ${caries.length ? caries.join(", ") : "—"}`);
  lines.push(`Restauração: ${rests.length ? rests.join(", ") : "—"}`);
  lines.push(`Ausente: ${missing.length ? missing.join(", ") : "—"}`);
  return lines.join("\n");
}

function setOdoMode(mode){
  state.odoMode = mode;
  document.querySelectorAll(".seg").forEach(b=>{
    b.classList.toggle("seg-active", b.dataset.mode === mode);
  });
  const label = ({
    carie:"Cárie",
    restauracao:"Restauração",
    ausente:"Ausente",
    limpar:"Limpar"
  })[mode] || "—";
  $("odoModePill").textContent = `Modo: ${label}`;
}

// -------------------- IMAGE HANDLING --------------------
function handleImageFile(file){
  if(!file) return;
  const okTypes = ["image/jpeg","image/jpg","image/png","image/webp","image/heic","image/heif"];
  // alguns iPhones usam HEIC; o navegador pode ou não suportar preview.
  if(file.type && !okTypes.includes(file.type)){
    toast("Formato não suportado. Use PNG ou JPEG.");
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    state.imageDataUrl = reader.result;
    $("imgPreview").src = state.imageDataUrl;
    $("imgPreview").style.display = "block";
    $("imgPlaceholder").style.display = "none";
    toast("Imagem anexada.");
  };
  reader.readAsDataURL(file);
}

function clearImage(){
  state.imageDataUrl = null;
  $("imgPreview").src = "";
  $("imgPreview").style.display = "none";
  $("imgPlaceholder").style.display = "block";
  $("imgInput").value = "";
  $("camInput").value = "";
  toast("Imagem removida.");
}

// -------------------- PDF GENERATION --------------------
function safe(v){ return (v ?? "").toString().trim(); }

function generatePdf(){
  const { jsPDF } = window.jspdf || {};
  if(!jsPDF){
    toast("Erro: biblioteca de PDF não carregou.");
    return;
  }
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();

  const margin = 40;
  let y = 46;

  const title = "Plano de Tratamento — PlanoOdonto (piloto educacional)";
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text(title, margin, y);
  y += 18;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  const now = new Date();
  doc.text(`Gerado em: ${now.toLocaleString("pt-BR")}`, margin, y);
  y += 16;

  function section(name){
    y += 10;
    doc.setDrawColor(120);
    doc.setLineWidth(0.6);
    doc.line(margin, y, W - margin, y);
    y += 14;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text(name, margin, y);
    y += 12;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
  }

  function kv(label, value){
    const line = `${label}: ${safe(value) || "—"}`;
    const lines = doc.splitTextToSize(line, W - margin*2);
    doc.text(lines, margin, y);
    y += lines.length * 12;
    if(y > H - 80){ doc.addPage(); y = 46; }
  }

  function paragraph(label, value){
    doc.setFont("helvetica", "bold");
    doc.text(label, margin, y);
    y += 12;
    doc.setFont("helvetica", "normal");
    const txt = safe(value) || "—";
    const lines = doc.splitTextToSize(txt, W - margin*2);
    doc.text(lines, margin, y);
    y += lines.length * 12;
    if(y > H - 80){ doc.addPage(); y = 46; }
  }

  // ANAMNESE
  section("Anamnese");
  kv("Iniciais", $("an_initials").value);
  kv("Sexo", $("an_sex").value);
  kv("Idade", $("an_age").value);
  kv("Queixa principal", $("an_chiefComplaint").value);
  paragraph("História Médica", $("an_medHistory").value);

  paragraph("História da doença atual (HDA)", $("an_hda").value);
  paragraph("História buco-dental", $("an_oralHistory").value);
  paragraph("Outros achados sistêmicos", $("an_otherMedical").value);
  paragraph("Complemento do dentista (anamnese)", $("an_dentistNotes").value);

  // EXAME FÍSICO
  section("Exame Físico");
  kv("PA (mmHg)", $("ph_bp").value);
  kv("FC (bpm)", $("ph_hr").value);
  paragraph("Achados odontológicos", $("ph_findings").value);
  paragraph("Observações do dentista (exame físico)", $("ph_notes").value);
  paragraph("Odontograma (resumo)", $("odo_summary").value);

  // COMPLEMENTARES
  section("Exames Complementares");
  const checks = [
    $("co_rx").checked ? "Radiografia" : null,
    $("co_cbct").checked ? "CBCT" : null,
    $("co_photo").checked ? "Foto clínica" : null,
    $("co_other").checked ? "Outros" : null,
  ].filter(Boolean).join(", ");
  kv("Tipos marcados", checks || "—");
  paragraph("Descrição / laudo do exame", $("co_notes").value);

  // (Opcional) Inserir imagem no PDF se existir (tenta)
  if(state.imageDataUrl){
    try{
      if(y > H - 280){ doc.addPage(); y = 46; }
      doc.setFont("helvetica","bold");
      doc.text("Imagem anexada", margin, y);
      y += 10;

      // tenta detectar formato
      const isPng = state.imageDataUrl.startsWith("data:image/png");
      const isJpg = state.imageDataUrl.startsWith("data:image/jpeg") || state.imageDataUrl.startsWith("data:image/jpg");
      const fmt = isPng ? "PNG" : (isJpg ? "JPEG" : null);

      if(fmt){
        const imgW = W - margin*2;
        const imgH = 220;
        y += 10;
        doc.addImage(state.imageDataUrl, fmt, margin, y, imgW, imgH, undefined, "FAST");
        y += imgH + 6;
      } else {
        doc.setFont("helvetica","normal");
        doc.text("Formato de imagem não inserido no PDF (preview ok, mas PDF pode não suportar).", margin, y);
        y += 12;
      }
    } catch (e){
      doc.setFont("helvetica","normal");
      doc.text("Não foi possível inserir a imagem no PDF (limitação do navegador).", margin, y);
      y += 12;
    }
  }

  // PLANO
  section("Plano de Tratamento (por fases)");
  paragraph("Fase I", $("pl_phase1").value);
  paragraph("Fase II", $("pl_phase2").value);
  paragraph("Fase III", $("pl_phase3").value);
  paragraph("Fase IV", $("pl_phase4").value);

  const initials = safe($("an_initials").value) || "Paciente";
  doc.save(`PlanoTratamento_${initials.replace(/[^\w.-]+/g,"_")}.pdf`);
  toast("PDF gerado.");
}

// -------------------- DEMO TEXT --------------------
function demoText(){
  return `Paciente J.M.S., sexo feminino, 42 anos.
Queixa principal: dor intensa no dente 36 há 3 dias, piora à mastigação. Relata sensibilidade ao frio.
História da doença atual: iniciou há 3 dias, com edema leve e dor espontânea; tomou dipirona com alívio parcial.
História buco-dental: higiene irregular, relata sangramento gengival ao escovar.
Comorbidades: hipertensão (HAS) em uso de losartana. Nega diabetes. Nega alergias.
Exame físico: PA 140/90 mmHg; FC 86 bpm.
Achados: cárie em 36, gengivite, sangramento gengival, mobilidade grau I em 31/41. Suspeita de perda óssea.`;
}

// -------------------- RESET --------------------
function resetAll(){
  // textos
  $("clinicalText").value = "";
  $("btnGoTabs").disabled = true;

  // anamnese
  ["an_initials","an_sex","an_age","an_chiefComplaint","an_htn","an_dm","an_hda","an_oralHistory","an_otherMedical","an_dentistNotes","an_originalText"].forEach(id=>{
    const el = $(id);
    if(!el) return;
    if(el.tagName === "SELECT") el.value = "";
    else el.value = "";
  });

  // físico
  ["ph_bp","ph_hr","ph_findings","ph_notes"].forEach(id => $(id).value = "");

  // complementares
  ["co_notes"].forEach(id => $(id).value = "");
  ["co_rx","co_cbct","co_photo","co_other"].forEach(id => $(id).checked = false);
  clearImage();

  // plano
  ["pl_phase1","pl_phase2","pl_phase3","pl_phase4"].forEach(id => $(id).value = "");

  // odontograma
  state.odontogram = {};
  renderOdontogram();
  setOdoMode("carie");

  state.extracted = null;
  toast("Reset concluído.");
  showScreen("screenWelcome");
}

// -------------------- INIT --------------------
function init(){
  $("year").textContent = new Date().getFullYear();

  // Tabs
  document.querySelectorAll(".tab").forEach(btn => {
    btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
  });

  // Extract
  $("btnExtract").addEventListener("click", () => {
    const raw = $("clinicalText").value;
    if(!raw.trim()){
      toast("Digite o quadro clínico primeiro.");
      return;
    }
    const ex = extractClinicalData(raw);
    state.extracted = ex;
    fillFromExtraction(ex);
    $("btnGoTabs").disabled = false;
    toast("Dados extraídos. Revise e edite.");
    // já deixa o texto original visível na anamnese
    $("an_originalText").value = ex.originalText;
  });

  $("btnGoTabs").addEventListener("click", () => {
    if(!state.extracted){
      toast("Extraia os dados primeiro.");
      return;
    }
    showScreen("screenTabs");
    setActiveTab("anamnesis");
  });

  // Plan navigation
  $("btnOpenPlan").addEventListener("click", () => showScreen("screenPlan"));
  $("btnOpenPlan2").addEventListener("click", () => showScreen("screenPlan"));
  $("btnBackTabs").addEventListener("click", () => showScreen("screenTabs"));

  // Odontogram mode
  document.querySelectorAll(".seg").forEach(b=>{
    b.addEventListener("click", ()=> setOdoMode(b.dataset.mode));
  });

  // Images
  $("imgInput").addEventListener("change", (e)=> handleImageFile(e.target.files?.[0]));
  $("camInput").addEventListener("change", (e)=> handleImageFile(e.target.files?.[0]));
  $("btnClearImg").addEventListener("click", clearImage);

  // PDF
  $("btnGeneratePdf").addEventListener("click", generatePdf);

  // Topbar
  $("btnReset").addEventListener("click", resetAll);
  $("btnDemo").addEventListener("click", () => {
    $("clinicalText").value = demoText();
    toast("Exemplo carregado.");
  });

  // First render
  renderOdontogram();
  setOdoMode("carie");
}

document.addEventListener("DOMContentLoaded", init);


// Hide loading overlay (premium: tempo mínimo + fade suave)
const overlay = document.getElementById("loadingOverlay");
if (overlay) {
  const MIN_LOADING_MS = 5000;
  const start = performance.now();

  const hide = () => {
    const elapsed = performance.now() - start;
    const wait = Math.max(0, MIN_LOADING_MS - elapsed);
    setTimeout(() => {
      overlay.classList.add("hide");
      overlay.setAttribute("aria-hidden", "true");
    }, wait);
  };

  requestAnimationFrame(() => requestAnimationFrame(hide));
}