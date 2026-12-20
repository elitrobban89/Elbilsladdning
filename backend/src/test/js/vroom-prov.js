/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för fliken "Nyheter & siffror" i ev-app.js.
 *
 * Kör:  node backend/src/test/js/vroom-prov.js
 *
 * Klipper ut buildNyhetsHtml ur den riktiga ev-app.js och KÖR den — ingen kopia av logiken
 * finns här. Samma skäl som funfact-provet: en ReferenceError syns först när raden körs, och
 * just den här funktionen körs bara när backenden svarat med data, alltså aldrig lokalt.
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
const block = [klipp("  function evNar("), klipp("  function evKortskal("), klipp("  function evNyhetskort("), klipp("  function evVideokort("), klipp("  function evVideor("), klipp("  function evVagg("), klipp("  function evStaplar("), klipp("  function evPelare("), klipp("  function evDiagram("), klipp("  function evBegrepp("), klipp("  function buildNyhetsHtml(")].join("\n");

let fel = 0;
function prov(namn, fn) {
  try { fn(); console.log("  ok    " + namn); }
  catch (e) { fel++; console.log("  FEL   " + namn + "\n          " + e.message); }
}

// esc() bor någon annanstans i filen och är kortets enda yttre beroende. Den skickas in i
// stället för att klippas ut också — provet gäller kortet, inte escapningen.
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
                  .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function bygg(state) {
  return new Function("state", "esc", block + "\n  return buildNyhetsHtml();")(state, esc);
}

const TOPP = {
  manad: "augusti 2026", kalla: "Vroom", sammanstalltAv: "Studio Esse",
  lank: "https://www.youtube.com/watch?v=L0PRKpNZMZE",
  bilar: [
    { plats: 1, modell: "EX40", marke: "Volvo", antal: 731 },
    { plats: 2, modell: "ID.7", marke: "Volkswagen", antal: 515 },
    { plats: 3, modell: "EV3", marke: "Kia", antal: 485 }
  ]
};

const NYHETER = {
  manad: "september 2026", kalla: "Vroom", kallLank: "https://www.mynewsdesk.com/se/vroom",
  nyheter: [
    { rubrik: "Begagnatmarknaden möter nya utmaningar", sammanfattning: "Minskade med 12 %.",
      lank: "https://www.mynewsdesk.com/se/vroom/pressreleases/x", datum: "2026-09-08", manad: "september 2026" }
  ]
};

const tomt = { vroomTopp: null, vroomNyheter: null, elbilsnyheter: null };

const dagSedan = n => { const d = new Date(); d.setDate(d.getDate() - n);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const PRESS = [
  { rubrik: "Nya snabbladdare i Östersund", kalla: "CarUp", lank: "https://carup.se/a/", datum: dagSedan(0), amne: "Laddning" },
  { rubrik: "EU röstar om utsläppsmål", kalla: "M3", lank: "https://www.m3.se/b/", datum: dagSedan(1), amne: "Regler" }
];
const kort = h => h.split('class="ev-vid ').slice(1);

console.log("\nNyheter & siffror ur ev-app.js\n");

prov("utan data byggs INGET kort — fliken ska inte finnas alls", () => {
  const h = bygg(tomt);
  if (h !== "") throw new Error("förväntade tom sträng, fick " + h.length + " tecken");
});

prov("topplistan renderas med plats, modell, märke och antal", () => {
  const h = bygg({ ...tomt, vroomTopp: TOPP });
  if (!h.includes('id="ev-nyhetsvagg"')) throw new Error("väggen saknas");
  if (!h.includes("EX40")) throw new Error("modellen saknas");
  if (!h.includes("Volvo")) throw new Error("märket saknas");
  if (!h.includes("731")) throw new Error("antalet saknas");
  if (!h.includes("augusti 2026")) throw new Error("månaden saknas i rubriken");
});

prov("källan står utskriven med Vroom först", () => {
  const h = bygg({ ...tomt, vroomTopp: TOPP });
  if (!h.includes("Källa: Vroom, sammanställt av")) throw new Error("Vroom saknas som källa");
  if (!h.includes("Studio Esse")) throw new Error("sammanställaren saknas");
  if (!h.includes('rel="noopener"')) throw new Error("extern länk utan noopener");
});

prov("rubriken säger elbilar, inte personbilar", () => {
  // Källan skriver "Topp 25 personbilar" men listan är renodlat BEV — se VroomTopCarsService.
  const h = bygg({ ...tomt, vroomTopp: TOPP });
  if (!h.includes("Mest registrerade elbilarna")) throw new Error("fel rubrik");
});

prov("topplistan först, sedan Vrooms nyaste, sedan pressen med nyast först", () => {
  const h = bygg({ vroomTopp: TOPP, vroomNyheter: NYHETER, elbilsnyheter: PRESS.slice().reverse() });
  const ordning = ["EX40", "Begagnatmarknaden", "Östersund", "utsläppsmål"].map(t => h.indexOf(t));
  if (ordning.some((x, i) => x < 0 || (i && x < ordning[i - 1]))) throw new Error("fel ordning: " + ordning);
  if (kort(h).length !== 4) throw new Error("förväntade 4 kort, fick " + kort(h).length);
});

prov("pressen ensam räcker för att fliken ska finnas", () => {
  if (kort(bygg({ ...tomt, elbilsnyheter: PRESS })).length !== 2) throw new Error("korten saknas");
});

prov("dagens nyheter räknas och märks, gårdagens inte", () => {
  const h = bygg({ ...tomt, elbilsnyheter: PRESS });
  if (!h.includes("1 ny i dag.")) throw new Error("antalet saknas");
  const [forsta, andra] = kort(h);
  if (!forsta.includes("Ny i dag") || andra.includes("Ny i dag")) throw new Error("fel kort är märkt");
  if (!andra.includes("M3 · i går")) throw new Error("källa och dag saknas");
});

prov("en knapp per ämne, med rätt antal", () => {
  const h = bygg({ vroomTopp: TOPP, vroomNyheter: NYHETER, elbilsnyheter: PRESS });
  const val = [...h.matchAll(/data-vid-kanal="([^"]*)" aria-pressed="(?:true|false)">[^<]*<span>(\d+)/g)].map(m => m[1] + m[2]);
  if (val.join() !== "4,Siffror2,Laddning1,Regler1") throw new Error(val.join());
});

prov("varje nyhet får en bild av begreppet, vald ur rubriken", () => {
  const n = rubrik => ({ rubrik, kalla: "CarUp", lank: "https://carup.se/x/", datum: dagSedan(1), amne: "Övrigt" });
  const h = bygg({ ...tomt, elbilsnyheter: [n("Privatleasa Model Y"), n("Laddhybrid återkallas"), n("Något helt annat")] });
  const namn = [...h.matchAll(/Begreppet: <strong>([^<]*)/g)].map(m => m[1]);
  if (namn.join() !== "Privatleasing,Återkallelse,Så fungerar en elbil") throw new Error(namn.join());
});

prov("kortet leder till tidningen, och bara till en https-adress", () => {
  const h = bygg({ ...tomt, elbilsnyheter: [PRESS[0], { ...PRESS[1], lank: "javascript:alert(1)" }] });
  if (!h.includes('href="https://carup.se/a/" target="_blank" rel="noopener"')) throw new Error("länken saknas");
  if (h.includes("javascript:")) throw new Error("farlig länk släpptes igenom");
});

prov("text utifrån escapas — kortet skrivs med innerHTML", () => {
  const h = bygg({ ...tomt, vroomNyheter: { ...NYHETER, nyheter: [{
    rubrik: "<img src=x onerror=alert(1)>", sammanfattning: "a & b", lank: "", datum: "2026-09-08" }] } });
  if (h.includes("<img src=x")) throw new Error("rubriken escapades inte");
  if (!h.includes("&lt;img")) throw new Error("förväntade escapad rubrik");
  if (!h.includes("a &amp; b")) throw new Error("sammanfattningen escapades inte");
});

prov("nyhet utan länk får ingen tom länkrad", () => {
  const h = bygg({ ...tomt, vroomNyheter: { ...NYHETER, nyheter: [{
    rubrik: "R", sammanfattning: "S", lank: "", datum: "2026-09-08" }] } });
  if (h.includes("href=")) throw new Error("kortet blev en länk utan adress");
});

// Kvartalsvideon Q3 2026 gav bara namnen i ordning — backenden skickar antal: null.
const Q3 = {
  manad: "Q3 2026", kalla: "Vroom", sammanstalltAv: "Studio Esse",
  lank: "https://www.youtube.com/watch?v=lCeDshCo5XY",
  ingress: "Tesla Model Y blev septembers mest sålda bil & Volvo EX40 vann kvartalet.",
  bilar: [
    { plats: 1, modell: "EX40", marke: "Volvo", antal: null },
    { plats: 2, modell: "Model Y", marke: "Tesla", antal: null }
  ]
};

prov("lista utan antal: ingen antalskolumn och inget 'null' i kortet", () => {
  const h = bygg({ ...tomt, vroomTopp: Q3 });
  if (h.includes("null")) throw new Error("null skrevs ut");
  if (/ev-topp-plats">1<\/span>.*?<b>/.test(h)) throw new Error("ett antal skrevs ut fast det saknas");
  if (!h.includes("Mest sålda elbilarna · Q3 2026")) throw new Error("fel rubrik för kvartalslistan");
  if (!h.includes("Model Y")) throw new Error("modellen saknas");
});

prov("ingressen visas och escapas", () => {
  const h = bygg({ ...tomt, vroomTopp: Q3 });
  if (!h.includes("septembers mest sålda bil &amp; Volvo")) throw new Error("ingressen saknas eller escapades inte");
  const utan = bygg({ ...tomt, vroomTopp: TOPP });
  if (utan.includes("undefined")) throw new Error("topplista utan ingress skrev undefined");
});

console.log(fel ? "\n" + fel + " prov FÖLL\n" : "\nAlla prov gröna\n");
process.exit(fel ? 1 : 0);
