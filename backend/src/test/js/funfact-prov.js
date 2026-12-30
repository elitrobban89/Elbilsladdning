/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för tipskorten i ev-app.js.
 *
 * Kör:  node backend/src/test/js/funfact-prov.js
 *
 * Klipper ut buildFunfactHtml ur den riktiga ev-app.js och kör den — ingen kopia av logiken
 * finns här. Provet skrevs 2026-08-18 efter att en utbrytning av just den funktionen skickade
 * "data is not defined" till drift: en ReferenceError syns först när raden KÖRS, och den
 * raden kördes bara när AI:n gett ett svar. En syntaxkoll hade aldrig fångat det.
 */
const fs = require("fs");
const path = require("path");

const APP = path.join(__dirname, "..", "..", "main", "resources", "static", "ev-app.js");
const kalla = fs.readFileSync(APP, "utf8");

/** Klipper ut en funktion ur ev-app.js: från raden den börjar på till första raden som är exakt "  }". */
function klipp(start) {
  const i = kalla.indexOf(start);
  if (i < 0) { console.error("Hittade inte '" + start.trim() + "' i ev-app.js — har den döpts om?"); process.exit(1); }
  const rader = kalla.slice(i).split("\n");
  const slut = rader.findIndex((r, n) => n > 0 && r === "  }");
  if (slut < 0) { console.error("Hittade inte funktionens slut"); process.exit(1); }
  return rader.slice(0, slut + 1).join("\n");
}
const block = ["  const ELBILSPREMIE = [[0, 'Ingen premie', '']];\n", klipp("  function buildByta("), klipp("  function buildResekostnad("), klipp("  function evNar("), klipp("  function evKortskal("), klipp("  function evNyhetskort("), klipp("  function evVideokort("), klipp("  function evVideor("), klipp("  function evAmnen("), klipp("  function evAmne("), klipp("  function evVagg("), klipp("  function evStaplar("), klipp("  function evPelare("), klipp("  function evDiagram("), klipp("  function evBegrepp("), klipp("  function buildTankaLadda("), klipp("  function buildKwGuide("), klipp("  function buildVideoguide("), klipp("  function evBil("), klipp("  function buildFunfactHtml(")].join("\n");

let fel = 0;
function prov(namn, fn) {
  try { fn(); console.log("  ok    " + namn); }
  catch (e) { fel++; console.log("  FEL   " + namn + "\n          " + e.message); }
}

const ESC = kalla.match(/  function esc\(s\) \{[\s\S]*?\n  \}/);
if (!ESC) { console.error("Hittade inte esc() i ev-app.js"); process.exit(1); }

/** Kör funktionen med ett givet state. */
function bygg(state, funFact) {
  return new Function("state", ESC[0] + "\n" + block + "\n  return buildFunfactHtml(" + JSON.stringify(funFact || null) + ");")(state);
}

const tomtState = { evSalesRank: [], valueRetention: [], valueRetentionKalla: "" };

console.log("\nTipskorten ur ev-app.js\n");

prov("förstavyn: utan bil, utan AI-fakta, utan synkad data", () => {
  const h = bygg(tomtState, null);
  if (!h.includes('id="ev-tipsvagg"')) throw new Error("väggen saknas");
  if (!h.includes("Euro 7")) throw new Error("de statiska fakta saknas");
});

prov("AI-faktat kommer med i sökresultatet — grenen som brast 2026-08-18", () => {
  const h = bygg(tomtState, "AI-genererat testfakta 12345");
  if (!h.includes("AI-genererat testfakta 12345")) throw new Error("funFact kom inte med");
});

prov("topplisteraden byggs av försäljningsstatistiken", () => {
  const h = bygg({ ...tomtState, evSalesRank: [
    { model: "Volvo EX40", units: 8788, periodLabel: "2025" },
    { model: "Tesla Model Y", units: 5000 }] }, null);
  if (!h.includes("Volvo EX40")) throw new Error("topplisteraden saknas");
});

prov("fyndraden byggs av värdetappslistan, med BÅDA källorna utskrivna", () => {
  const h = bygg({ ...tomtState,
    valueRetention: [{ model: "Audi e-tron 55 quattro", retentionPct: 38, newPriceKr: 970000,
                       medianPriceKr: 368600, cheapestPriceKr: 299000, adCount: 28 }],
    valueRetentionKalla: "Nypris enligt Kvdbil och Bilpriser (kvd.se, 2024-01-22)" }, null);
  if (!h.includes("Audi e-tron 55 quattro")) throw new Error("modellen saknas");
  if (!h.includes("62 %")) throw new Error("värdetappet ska visas som 100 - kvar, alltså 62 %");
  if (!h.includes("Kvdbil")) throw new Error("nyprisets källa måste stå utskriven");
  if (!h.includes("Blocket")) throw new Error("medianprisets källa måste stå utskriven");
  if (!h.includes("28 annonser")) throw new Error("underlaget måste framgå");
});

prov("fyndraden UTEBLIR när värdetappslistan är tom", () => {
  const h = bygg(tomtState, null);
  if (h.includes("Fyndläge på begagnad el:")) throw new Error("fyndraden byggdes utan data");
});

prov("saknad billigast-uppgift fäller inte raden", () => {
  const h = bygg({ ...tomtState,
    valueRetention: [{ model: "Testbil", retentionPct: 50, newPriceKr: 400000,
                       medianPriceKr: 200000, cheapestPriceKr: null, adCount: 7 }],
    valueRetentionKalla: "källa" }, null);
  if (!h.includes("Testbil")) throw new Error("raden byggdes inte");
  if (h.includes("billigaste exemplaret på null")) throw new Error("null läckte ut i texten");
});

// ── De tre dynamiska raderna som kom till 2026-09-08 ────────────────────────
// Proven räknar EFTER, de kollar inte bara att en rad finns: hela poängen med att räkna
// siffrorna i stället för att skriva dem för hand är att de blir rätt, och en rad som visar
// fel tal är sämre än ingen rad alls.

prov("laddprisraden räknar skillnaden och kvoten ur operatörstabellen", () => {
  const h = bygg({ ...tomtState, laddpriser: {
    cheapest: { operator: "Lidl", priceKr: 2.99 },
    priciest: { operator: "Ionity", priceKr: 6.96 },
    avgNationalKr: 4.71 } }, null);
  if (!h.includes("Lidl") || !h.includes("Ionity")) throw new Error("nätverken saknas");
  if (!h.includes("2,99 kr/kWh")) throw new Error("priset ska skrivas med decimalkomma");
  // (6,96 - 2,99) × 50 kWh = 198,50 → 199 kr
  if (!h.includes("199 kr")) throw new Error("skillnaden per 50 kWh räknades fel");
  // 6,96 / 2,99 = 2,33 → 2,3 gånger
  if (!h.includes("2,3 gånger")) throw new Error("kvoten räknades fel");
  if (!h.includes("4,71 kr/kWh")) throw new Error("snittet saknas");
});

prov("laddprisraden UTEBLIR utan tabelluppgifter", () => {
  const h = bygg(tomtState, null);
  if (h.includes("Var du laddar avgör priset")) throw new Error("raden byggdes utan data");
});

prov("elområdesraden tar lägsta mot högsta zonen och bär brasklappen", () => {
  const h = bygg({ ...tomtState, elzoner: [
    { zone: "SE1", spot: 0.21 }, { zone: "SE3", spot: 0.58 },
    { zone: "SE4", spot: 0.94 }, { zone: "SE2", spot: 0.24 }] }, null);
  if (!h.includes("21 öre/kWh") || !h.includes("SE1")) throw new Error("lägsta zonen fel");
  if (!h.includes("94 öre") || !h.includes("SE4")) throw new Error("högsta zonen fel");
  if (!h.includes("73 öre</strong> i skillnad")) throw new Error("skillnaden räknades fel");
  // Utan brasklappen jämför läsaren spotpris med sin elräkning och tror att vi räknat fel
  if (!h.includes("energiskatt")) throw new Error("brasklappen om skatt/nät/moms saknas");
});

prov("elområdesraden UTEBLIR när zonerna kostar lika mycket", () => {
  const h = bygg({ ...tomtState, elzoner: [
    { zone: "SE1", spot: 0.502 }, { zone: "SE4", spot: 0.504 }] }, null);
  if (h.includes("i skillnad på spotpriset")) throw new Error("raden byggdes utan en skillnad att visa");
});

prov("effektraden räknar bilarna i databasen och pekar ut den snabbaste", () => {
  const bilar = [];
  for (let i = 0; i < 6; i++) bilar.push({ name: "Snabb " + i, maxDcKw: 180 });
  for (let i = 0; i < 4; i++) bilar.push({ name: "Långsam " + i, maxDcKw: 50 });
  bilar.push({ name: "Toppbilen", maxDcKw: 350 });
  // Utan DC alls ska inte räknas med bland de snabbladdande
  bilar.push({ name: "Zoe", maxDcKw: 0 });
  const h = bygg({ ...tomtState, cars: bilar }, null);
  if (!h.includes("<strong>11</strong> snabbladdande")) throw new Error("Zoe utan DC räknades med");
  if (!h.includes("<strong>7</strong> minst 150 kW")) throw new Error("antalet över 150 kW fel");
  if (!h.includes("<strong>4</strong> ligger under 100 kW")) throw new Error("antalet under 100 kW fel");
  if (!h.includes("Toppbilen")) throw new Error("den snabbaste bilen pekas inte ut");
  if (!h.includes("350 kW")) throw new Error("toppeffekten saknas");
});

prov("effektraden UTEBLIR när bildatabasen inte hunnit hem", () => {
  const h = bygg({ ...tomtState, cars: [{ name: "Enda bilen", maxDcKw: 150 }] }, null);
  if (h.includes("Stolpens effekt är sällan taket")) throw new Error("raden byggdes på ett för tunt underlag");
});

// Laddtipsen (2026-09-27) går genom esc(), som bor UTANFÖR buildFunfactHtml. Klipps den inte
// med blir det precis 08-18-felet igen: en ReferenceError som bara syns när det finns tips.
function byggMedEsc(state) {
  return new Function("state", ESC[0] + "\n" + block + "\n  return buildFunfactHtml(null);")(state);
}

prov("nattrutinens laddtips kommer med, med källa och fetstil", () => {
  const h = byggMedEsc({ ...tomtState, laddtips: [
    { ikon: "⚡", text: "Toppeffekten säger mindre än **laddkurvan**.", kalla: "Teknikens Värld" }] });
  if (!h.includes("<strong>laddkurvan</strong>")) throw new Error("fetstilen blev inte <strong>");
  if (!h.includes(">Teknikens Värld<")) throw new Error("källan saknas");
});

prov("ett laddtips med HTML körs ALDRIG - det escapas", () => {
  const h = byggMedEsc({ ...tomtState, laddtips: [
    { ikon: "⚡", text: "Tips <img src=x onerror=alert(1)> **fet**", kalla: "<script>x</script>" }] });
  if (h.includes("<img src=x") || h.includes("<script>")) throw new Error("taggen släpptes igenom");
  if (!h.includes("&lt;img")) throw new Error("taggen escapades inte");
});

prov("Carla-raden bär antal, medianpris och Carlas rubrik - escapad", () => {
  const h = byggMedEsc({ ...tomtState, carla: { manad: "augusti 2026", antal: 7246, medianprisKr: 351990,
    rubrik: "Tesla och Volvo <b>står</b> för var tredje" } });
  if (!h.includes("7 246") && !h.includes("7 246")) throw new Error("antalet saknas");
  if (!h.includes("Carlas Elbilsindex")) throw new Error("källan saknas");
  if (h.includes("<b>står</b>")) throw new Error("rubriken escapades inte");
});

prov("Carla-raden UTEBLIR när flödet inte svarat", () => {
  const h = byggMedEsc({ ...tomtState });
  if (h.includes("Carlas Elbilsindex")) throw new Error("raden byggdes utan data");
});

prov("värdetappet roterar mellan modellerna och räknar åldern ur årsmodellen", () => {
  const lista = ["A-bil", "B-bil", "C-bil"].map(m => ({ model: m, modelYear: 2021, retentionPct: 50,
    newPriceKr: 400000, medianPriceKr: 200000, cheapestPriceKr: null, adCount: 7 }));
  const vecka = Math.floor(Date.now() / (7 * 24 * 3600 * 1000));
  const h = byggMedEsc({ ...tomtState, valueRetention: lista, valueRetentionKalla: "k" });
  if (!h.includes(lista[vecka % 3].model)) throw new Error("fel modell för veckan");
  const ar = new Date().getFullYear() - 2021;
  if (!h.includes("på " + ar + " år")) throw new Error("åldern räknades inte ur årsmodellen");
});

const iDag = n => { const d = new Date(); d.setDate(d.getDate() - n);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const dagensKort = h => h.slice(h.indexOf("ev-tips-dagens"), h.indexOf("ev-kw\""));

prov("nattens tips ligger överst och står bara en gång", () => {
  const h = byggMedEsc({ ...tomtState, laddtips: [
    { ikon: "⚡", text: "Gammalt tips om laddning i kyla.", kalla: "A", datum: iDag(40) },
    { ikon: "❄️", text: "Nattens tips om förvärmning.", kalla: "B", datum: iDag(0) }] });
  if (!dagensKort(h).includes("Nattens tips") || !h.includes("Nytt tips i dag")) throw new Error("fel tips överst");
  if (h.split("Nattens tips").length !== 2) throw new Error("tipset står två gånger");
});

prov("utan nytt tips turas tipsen om, ett per dag", () => {
  const riktig = Date, sedda = new Set();
  try {
    for (let n = 0; n < 5; n++) {
      global.Date = class extends riktig { constructor(...a) { a.length ? super(...a) : super(2026, 11, 10 + n, 12); } };
      sedda.add(dagensKort(bygg(tomtState, null)));
    }
  } finally { global.Date = riktig; }
  if (sedda.size !== 5) throw new Error("bara " + sedda.size + " olika tips på fem dagar");
});

prov("veckans tips står före de äldre och märks som nya", () => {
  const h = byggMedEsc({ ...tomtState, laddtips: [{ ikon: "⚡", text: "Färskt tips om snabbladdning.", kalla: "A", datum: iDag(1) }] });
  const efterGuiden = h.slice(h.indexOf("ev-kw\""));
  if (!dagensKort(h).includes("Färskt tips") && efterGuiden.indexOf("Färskt tips") > efterGuiden.indexOf("IONITY")) throw new Error("det färska ligger efter");
});

prov("ett tips med länk blir en länk, och bara till https", () => {
  const tips = lank => byggMedEsc({ ...tomtState, laddtips: [{ ikon: "🎬", text: "Videotips om kyla.", kalla: "Elbilsmagasinet", datum: iDag(1), lank }] });
  const h = tips("https://www.youtube.com/watch?v=abcdefghijk");
  if (!/<a class="ev-vid ev-tips[^>]*href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk"/.test(h) || !h.includes("Se videon")) throw new Error("länken saknas");
  if (tips("javascript:alert(1)").includes("javascript:")) throw new Error("farlig länk släpptes igenom");
});

prov("nybörjarguiden: varje kapitel öppnar videon på sin tid", () => {
  const h = bygg(tomtState, null);
  const kapitel = [...h.matchAll(/watch\?v=FTq3NMq26WI&amp;t=(\d+)s"[^>]*><small>(\d+):(\d\d)</g)];
  if (kapitel.length !== 9) throw new Error("förväntade 9 kapitel, fick " + kapitel.length);
  if (kapitel.some(([, t, m, s]) => +t !== m * 60 + +s)) throw new Error("tiden i länken stämmer inte med den som visas");
});

prov("varje tips har ett diagram eller ett begrepp under texten", () => {
  const h = bygg(tomtState, null);
  const kort = h.split('class="ev-vid ev-tips').slice(1).filter(k => !/^ ev-hel ev-(kw|vg|tl)"/.test(k));
  const utan = kort.filter(k => !/class="ev-(st|p3)"/.test(k) && !k.includes('class="ev-bg"'));
  if (kort.length < 20 || utan.length) throw new Error(utan.length + " av " + kort.length + " kort saknar bild");
});

prov("diagrammen i de fasta tipsen visar bara tal som står i texten", () => {
  const fasta = block.slice(block.indexOf("const staticFacts"), block.indexOf("const dynamicVardeFacts"));
  const rader = [...fasta.matchAll(/text: '(.*)', stapel: \['[^']*', (\[\[.*\]\])\]/g)];
  if (rader.length !== 9) throw new Error("förväntade 9 diagram, fick " + rader.length);
  for (const [, text, lista] of rader) for (const [namn, v] of eval(lista)) {
    // 100 är utgångsläget, och ett tapp på 20–40 % eller 24 % visas som det som är kvar.
    const ok = [v, 100 - v].some(x => x === 0 || new RegExp("(^|[^\\d,])" + String(x).replace(".", ",") + "0?(?![\\d])").test(text)) || { 8: /åtta år/, 5: /fem år/ }[v]?.test(text);
    if (!ok) throw new Error(namn + " " + v + " står inte i: " + text.slice(0, 60));
  }
});

prov("ett trasigt diagram från nattrutinen fäller inte tipset", () => {
  const h = byggMedEsc({ ...tomtState, laddtips: [{ ikon: "⚡", text: "Tips med trasigt diagram.", kalla: "A", datum: iDag(1), stapel: { enhet: "kW", rader: [{ namn: "x", varde: null }] } }] });
  if (!h.includes("Tips med trasigt diagram.") || h.includes("NaN")) throw new Error("tipset föll eller visar NaN");
});

prov("tanka eller ladda: timmarna går att räkna om ur antagandena på kortet", () => {
  const h = bygg(tomtState, null).split("ev-tl\"")[1].split("</a>")[0];
  const t = [...h.matchAll(/<b>([\d,]+) timmar<\/b>/g)].map(m => parseFloat(m[1].replace(",", ".")));
  if (t.join() !== [2.6, 3, 30].join()) throw new Error(t.join());
});

prov("ämneskartan samlar tips, nyheter och videor, och antalen stämmer", () => {
  const h = byggMedEsc({ ...tomtState,
    elbilsnyheter: [{ rubrik: "Nya snabbladdare i Östersund", kalla: "CarUp", lank: "https://carup.se/a/", datum: iDag(0), amne: "Laddning" }],
    bilvideor: { videor: [{ id: "rcq_ny8kZrA", titel: "Så hittar du billig snabbladdning", kanal: "Elbilsmagasinet", datum: iDag(2) }] } });
  for (const [, namn, , n] of h.matchAll(/class="ev-nod" data-vid-kanal="([^"]*)"(.*?)<span>(\d+)<\/span>/g)) {
    const kort = h.split('class="ev-vid ').slice(1).filter(k => !k.startsWith("ev-hel ev-hubb-rubrik") && k.includes('data-kanal="' + namn + '"')).length;
    if (kort !== +n) throw new Error(namn + ": " + n + " i kartan men " + kort + " kort");
  }
  const ladda = h.split('class="ev-vid ').filter(k => k.includes('data-kanal="Laddning"')).join("");
  if (!ladda.includes("Östersund") || !ladda.includes("rcq_ny8kZrA") || !ladda.includes("IONITY")) throw new Error("något saknas under Laddning");
});

prov("ämnet väljs efter det texten handlar om", () => {
  const amne = new Function(klipp("  function evAmne(") + "\n  return evAmne;")();
  for (const [text, typ, ratt] of [
    ["Rattlös i Tesla i krasch – nu reagerar polisen", "nyhet", "Säkerhet & fel"], ["Bakslag för elbilarna: EU röstar igenom mildare utsläppsmål", "nyhet", "Regler & skatt"],
    ["Volvos satsning: Återbäring till bilägare som laddar hemma", "nyhet", "Laddning"], ["Volvos stora lagermiss – måste sälja av bilar", "nyhet", "Pris & bransch"],
    ["Volkswagens räckviddsmaxare möter föregångaren", "nyhet", "Räckvidd & batteri"], ["Jeeps elektriska äventyrare gör entré i Europa", "nyhet", "Nya bilar & tester"],
    ["<b>B-läget</b> motorbromsar", "tips", "Vardag med elbil"]]) if (amne(text, typ) !== ratt) throw new Error(text + " → " + amne(text, typ));
});

prov("bildguiden: tiderna är batteriet delat med effekten", () => {
  const h = bygg(tomtState, null);
  const rader = [...h.matchAll(/<b>([\d,]+) kW<\/b>.*?<strong>([\d,]+) (tim|min)<\/strong>/g)];
  if (rader.length !== 2) throw new Error("förväntade 2 rader, fick " + rader.length);
  for (const [, kw, tid, enhet] of rader) {
    const t = n => parseFloat(n.replace(",", "."));
    const minuter = t(tid) * (enhet === "tim" ? 60 : 1);
    if (Math.abs(minuter * t(kw) / 60 - 60) > 1) throw new Error(kw + " kW gav " + tid + " " + enhet);
  }
});

prov("laddsidan: bilens egna mått, och en bil utan snabbladdning får inga snabbladdare", () => {
  const pris = kalla.slice(kalla.indexOf("// ===== PRISLOGIK BÖRJAR"), kalla.indexOf("// ===== PRISLOGIK SLUTAR"));
  const [satt, tips] = new Function(pris + klipp("  function evLaddSatt(") + klipp("  function evBilTips(") + "\n return [evLaddSatt, evBilTips];")();
  const ex60 = { name: "Volvo EX60", batteryKwh: 112, maxAcKw: 22, maxDcKw: 370, rangeKm: 810 }, p = { hemma: 2, publik: 5, snitt: 4.88 };
  const a = satt(ex60, 20, 80, { maxEffKw: 150 }, p);
  if (a.map(s => s.id).join() !== "box,publik,snabb,max") throw new Error(a.map(s => s.id).join());
  if (a[0].kw !== 11 || a[0].min !== 367 || a[0].kr !== 134 || a[2].kr !== 336) throw new Error(JSON.stringify(a));
  if (satt(ex60, 20, 80, { maxEffKw: 400 }, p).some(s => s.id === "max")) throw new Error("bilens max visas fast laddaren räcker");
  if (satt(ex60, 20, 80, null, p).map(s => s.id).join() !== "box,publik,max") throw new Error("utan laddare i närheten");
  const km = satt(ex60, 20, 80, null, p, { namn: "Kungsmässan", km: 0.6, kw: 22, kr: 5 })[1];
  if (km.namn !== "Publik laddare 22 kW" || km.info !== "Kungsmässan, 0,6 km · 5,00 kr/kWh" || km.kr !== 336) throw new Error(JSON.stringify(km));
  const langsam = { name: "X", batteryKwh: 20, maxAcKw: 3.7, maxDcKw: 0, rangeKm: 150 };
  if (satt(langsam, 20, 80, { maxEffKw: 150 }, p).map(s => s.id + s.kw).join() !== "box3.7,publik3.7") throw new Error("bil utan snabbladdning");
  if (tips(langsam, p, 1243).some(t => /%$|kW$/.test(t.rubrik))) throw new Error("snabbladdningstips för en bil som inte kan");
  for (const bil of [ex60, langsam]) for (const t of tips(bil, p, 1243)) for (const r of t.stapel[1]) if (!(r[1] >= 0)) throw new Error(t.rubrik + ": " + r);
});

prov("tipsens scener ritas med riktiga tal, för en snabb och en långsam bil", () => {
  const pris = kalla.slice(kalla.indexOf("// ===== PRISLOGIK BÖRJAR"), kalla.indexOf("// ===== PRISLOGIK SLUTAR"));
  const bygge = still => new Function("matchMedia", "esc", pris + klipp("  function evBilTips(") + klipp("  function evTipsScen(") + klipp("  function evBilSvg(") + "\n return [evBilTips, evTipsScen];")(() => ({ matches: still }), x => x);
  for (const still of [false, true]) {
    const [tips, scen] = bygge(still);
    for (const bil of [{ name: "MG5", batteryKwh: 61.1, maxAcKw: 11, maxDcKw: 87, rangeKm: 400 }, { name: "X", batteryKwh: 20, maxAcKw: 3.7, maxDcKw: 0, rangeKm: 150 }])
      for (const p of [{ hemma: 3, publik: 5, snitt: 4.88, bensin: 18.09, liter: 0.6 }, { hemma: 3, publik: 5, snitt: 4.88 }, { hemma: null, publik: null, snitt: 4.88 }])
        for (const t of tips(bil, p, 1243).filter(t => t.scen)) {
          const h = scen(t);
          if (/NaN|undefined|Infinity/.test(h)) throw new Error(t.scen + ": trasigt tal");
          if (still && /<animate/.test(h)) throw new Error(t.scen + " rör sig fast mindre rörelse är valt");
        }
  }
});

prov("rutan om att byta räknar gränsen, besparingen och återbetalningen", () => {
  const rakna = new Function("const ETS2_KR_PER_LITER = 1.11;\n" + klipp("  function evBytaRakna(") + "\n return evBytaRakna;")();
  const r = rakna({ liter: 0.6, bensin: 18, kwhMil: 1.8, el: 3, mil: 1000, kostnad: 54000 });
  if (Math.abs(r.grans - 9) > 1e-9) throw new Error("gräns " + r.grans);
  if (r.spar !== 5400 || r.ar !== 10 || r.ets !== 666) throw new Error(JSON.stringify(r));
  const med = premie => rakna({ liter: 0.6, bensin: 18, kwhMil: 1.8, el: 3, mil: 1000, kostnad: 54000, premie }).ar;
  if (med(46800) !== 7200 / 5400 || med(64800) !== 0) throw new Error("premien dras inte av rätt");
  if (rakna({ liter: null, kwhMil: 2, el: 2 }) !== null) throw new Error("räknade utan förbrukning");
  const utan = rakna({ liter: 0.6, bensin: null, kwhMil: 2, el: 2, mil: 1000 });
  if (utan.spar !== null || utan.ar !== null) throw new Error("gissade utan bensinpris");
  if (rakna({ liter: 0.3, bensin: 10, kwhMil: 2, el: 3, mil: 1000, kostnad: 1000 }).ar !== null) throw new Error("återbetalning fast elen är dyrare");
});

prov("rutan om att byta räknar på publik laddare, aldrig på hemmapriset", () => {
  const rita = klipp("  function evBytaRita(") + klipp("  function evBytaResa(") + klipp("  function evBytaSkala(");
  if (!/el = VANLIGT_PUBLIKT_KR/.test(rita) || !/const VANLIGT_PUBLIKT_KR = 5;/.test(kalla)) throw new Error("priset ska vara 5 kr/kWh");
  if (/laddning hemma|laddar hemma|El hemma|hemmaladdning|kWh hemma/.test(rita)) throw new Error("hemmaladdning nämns i jämförelsen");
});

prov("0 kr för bytet är ett svar, och premien räknas in i åren", () => {
  const rakna = new Function("const ETS2_KR_PER_LITER = 1.11;\n" + klipp("  function evBytaRakna(") + "\n return evBytaRakna;")();
  const ar = new Function(klipp("  function evBytaAr(") + "\n return evBytaAr;")();
  const bas = { liter: 0.6, bensin: 18, kwhMil: 1.8, el: 3, mil: 1000 };
  if (rakna({ ...bas, kostnad: 0 }).ar !== 0 || rakna({ ...bas, kostnad: null }).ar !== null) throw new Error("0 och tomt ska skiljas åt");
  if (ar(5400, 0, 0)[0].kr !== 5400 || ar(5400, 0, 46800)[0].kr !== 52200 || ar(5400, null, 46800)[0].kr !== 5400) throw new Error("startbeloppet");
  const a = ar(5400, 54000, 0), b = ar(5400, 81000, 0);
  if (a[9].ar !== 10 || a[9].kr !== 0 || b[9].ar !== 20 || b[9].kr !== 27000) throw new Error(JSON.stringify([a[9], b[9]]));
  if (ar(-1000, 0, 0)[9].kr !== -10000) throw new Error("dyrare el");
});

prov("laddning på gymmet och jobbet räknar milen, täckningen och kostnaden", () => {
  const pris = kalla.slice(kalla.indexOf("// ===== PRISLOGIK BÖRJAR"), kalla.indexOf("// ===== PRISLOGIK SLUTAR"));
  const [rakna, mil] = new Function(pris + klipp("  function evPlatsRakna(") + "\n return [evPlatsRakna, verkligaMil];")();
  const bil = { batteryKwh: 60, maxAcKw: 11, rangeKm: 400 }, gym = { id: "gym", kr: 5.23, kw: 22, tim: 2, ggr: 8 };
  const r = rakna({ bil, mil: 1200, restKr: 5, platser: [gym] }), g = r.rader[0], kwhMil = 60 / mil(400), behov = 100 * kwhMil;
  if (g.kw !== 11 || !g.begransad || g.gangKwh !== 22) throw new Error("bilen ska begränsa effekten: " + JSON.stringify(g));
  if (Math.abs(g.gangKr - 115.06) > 1e-6 || Math.abs(g.gangMil - 22 / kwhMil) > 1e-9) throw new Error(JSON.stringify(g));
  if (Math.abs(r.andel - Math.min(100, 176 / behov * 100)) > 1e-9) throw new Error("täckning " + r.andel);
  if (Math.abs(r.kr - (Math.min(176, behov) * 5.23 + Math.max(0, behov - 176) * 5)) > 1e-6) throw new Error("kostnad " + r.kr);
  const jobb = { id: "jobb", kr: 2, kw: 11, tim: 8, ggr: 20 }, b = rakna({ bil, mil: 1200, restKr: 5, platser: [jobb, gym] });
  if (b.rader[0].gangKwh !== 48) throw new Error("ett besök fyller högst 80 % av batteriet");
  if (Math.abs(b.andel - 100) > 1e-9 || b.rader[1].andel !== 0 || Math.abs(b.kr - behov * 2) > 1e-6) throw new Error("el som inte behövs ska inte kosta");
  const inga = rakna({ bil, mil: 1200, restKr: 2, platser: [] });
  if (inga.andel !== 0 || Math.abs(inga.kr - behov * 2) > 1e-6) throw new Error("bara hemma");
  if (rakna({ bil, mil: 0, restKr: 2, platser: [gym] }) !== null || rakna({ bil: { batteryKwh: 60 }, mil: 1200, restKr: 2, platser: [] }) !== null) throw new Error("räknade utan underlag");
});

prov("menyn skiljer på den egna bilen och det allmänna", () => {
  const h = bygg(tomtState, null), min = new Function(klipp("  function evArMin(") + "\n return evArMin;")();
  const noder = [...h.matchAll(/class="ev-nod([^"]*)" data-vid-kanal="([^"]*)"/g)].map(m => [m[2], m[1].includes("ev-nod-min")]);
  if (noder.length !== 14) throw new Error(noder.length + " noder");
  for (const [kanal, egen] of noder) if (min(kanal) !== egen) throw new Error(kanal + " ligger i fel system");
  for (const v of ["Min elbil", "Min laddning", "Elpriset", "Min räckvidd", "Planera rutt", "Resekostnad"]) if (!h.includes('data-verktyg="' + v + '"')) throw new Error(v + " saknar vy");
});

prov("räckvidden: vädret, körsträckan och jämförelsen", () => {
  const rackvidd = new Function(klipp("  function verkligaMil(") + klipp("  function evRackvidd(") + "\n return evRackvidd;")();
  const c40 = { name: "C40", batteryKwh: 66, rangeKm: 487 }, bilar = [c40, { rangeKm: 300 }, { rangeKm: 800 }, { rangeKm: 0 }];
  const a = rackvidd(c40, bilar, 100, "sommar", 1243), b = rackvidd(c40, bilar, 50, "smallkallt", 0);
  if (a.mil !== 41 || a.full !== 41 || a.vardag !== 25 || Math.round(a.dagar) !== 7 || a.antal !== 3 || a.slar !== 33 || a.langst !== 68) throw new Error(JSON.stringify(a));
  if (b.mil !== 12 || b.dagar !== null || b.kwhPerAr !== null || !(b.kwhPerMil > a.kwhPerMil)) throw new Error(JSON.stringify(b));
  if (rackvidd({ batteryKwh: 50, rangeKm: 0 }, bilar, 80, "sommar", 1243) !== null) throw new Error("bil utan räckvidd");
});

console.log(fel === 0 ? "\nAlla prov gröna\n" : "\n" + fel + " prov föll\n");
process.exit(fel === 0 ? 0 : 1);
