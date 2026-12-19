/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för videoväggen i ev-app.js.
 *
 * Kör:  node backend/src/test/js/video-prov.js
 *
 * Klipper ut buildVideoHtml ur den riktiga ev-app.js och KÖR den, samma upplägg som
 * vroom-prov.js: funktionen körs bara när backenden svarat, alltså aldrig lokalt.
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
const block = [klipp("  function evNar("), klipp("  function evKortskal("), klipp("  function evNyhetskort("), klipp("  function evVideokort("), klipp("  function evVideor("), klipp("  function evVagg("), klipp("  function buildVideoHtml(")].join("\n");

let fel = 0;
function prov(namn, fn) {
  try { fn(); console.log("  ok    " + namn); }
  catch (e) { fel++; console.log("  FEL   " + namn + "\n          " + e.message); }
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
                  .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function bygg(state) {
  return new Function("state", "esc", block + "\n  return buildVideoHtml();")(state, esc);
}

const LISTA = {
  kanal: "Alriks Bilar", kanalLank: "https://www.youtube.com/@alriksbilar",
  videor: [
    { id: "rcq_ny8kZrA", titel: "Därför är Volvos kris vår kris", kanal: "Alriks Bilar", datum: "2026-10-29", utvald: false },
    { id: "z1AENQtVddg", titel: "Test: BÄSTA FAMILJE-ELBILEN?", kanal: "Alriks Bilar", datum: "2026-08-31", utvald: true }
  ]
};

console.log("\nVideoväggen ur ev-app.js\n");

prov("utan data byggs INGET kort — fliken ska inte finnas alls", () => {
  if (bygg({ bilvideor: null }) !== "") throw new Error("förväntade tom sträng");
});

const kort = h => h.split('<a class="ev-vid ').slice(1);

prov("ett kort per video, i listans ordning", () => {
  const h = bygg({ bilvideor: LISTA });
  if (!h.includes('id="ev-videovagg"')) throw new Error("väggen saknas");
  const k = kort(h);
  if (k.length !== 2) throw new Error("förväntade 2 kort, fick " + k.length);
  if (!k[0].includes("rcq_ny8kZrA") || !k[1].includes("z1AENQtVddg")) throw new Error("fel ordning");
});

prov("länk och miniatyr byggs av id:t", () => {
  const h = bygg({ bilvideor: LISTA });
  if (!h.includes("https://www.youtube.com/watch?v=rcq_ny8kZrA")) throw new Error("videolänken saknas");
  if (!h.includes("https://i.ytimg.com/vi/rcq_ny8kZrA/mqdefault.jpg")) throw new Error("miniatyren saknas");
  if (!h.includes('rel="noopener"')) throw new Error("extern länk utan noopener");
});

prov("utvald och försäljning märks, en vanlig video märks inte", () => {
  const k = kort(bygg({ bilvideor: { ...LISTA, videor: [...LISTA.videor,
    { id: "3dHcq44U1q8", titel: "Oktober", kanal: "Studio Esse", datum: "2026-11-04", utvald: false, forsaljning: true }] } }));
  if (k[0].includes("ev-vid-marke")) throw new Error("vanlig video märktes");
  if (!k[1].includes('ev-vid-marke">Utvald<')) throw new Error("utvald saknar märke");
  if (!k[2].includes('ev-vid-marke">Försäljning<')) throw new Error("försäljning saknar märke");
});

prov("kanalfiltret: Alla först, sedan kanalerna med flest klipp överst", () => {
  const h = bygg({ bilvideor: { ...LISTA, videor: [
    { id: "AAAAAAAAAAA", titel: "T", kanal: "Blocket", datum: "2026-12-18" }, ...LISTA.videor] } });
  const val = [...h.matchAll(/data-vid-kanal="([^"]*)" aria-pressed="(true|false)">[^<]*<span>(\d+)/g)].map(m => m.slice(1).join("|"));
  const ratt = ["|true|3", "Alriks Bilar|false|2", "Blocket|false|1"];
  if (val.join() !== ratt.join()) throw new Error("fick " + val.join());
});

prov("ett id som inte ser ut som YouTubes slängs — inget främmande i src", () => {
  const h = bygg({ bilvideor: { ...LISTA, videor: [
    { id: '"><script>x</script>', titel: "Ond", kanal: "X", datum: "2026-10-30", utvald: false },
    LISTA.videor[0] ] } });
  if (h.includes("<script>")) throw new Error("ondsint id kom med");
  if (kort(h).length !== 1) throw new Error("förväntade 1 kort");
});

prov("bara ogiltiga id:n ger ingen vägg", () => {
  if (bygg({ bilvideor: { ...LISTA, videor: [{ id: "kort", titel: "T", kanal: "K", datum: "d" }] } }) !== "")
    throw new Error("väggen ritades utan giltig video");
});

prov("titel, kanal, datum och text escapas — väggen skrivs med innerHTML", () => {
  const h = bygg({ bilvideor: { ...LISTA, videor: [
    { id: "rcq_ny8kZrA", titel: "<img src=x onerror=alert(1)>", kanal: 'A & "B"', datum: "<i>", text: "5D-bio <b>" }] } });
  if (h.includes("<img src=x") || h.includes("<i>") || h.includes("<b>")) throw new Error("något escapades inte");
  if (!h.includes('data-kanal="A &amp; &quot;B&quot;"')) throw new Error("kanalen escapades inte i attributet");
});

prov("textraden ger ett brett kort, utan text ritas ingen tom rad", () => {
  const [med] = kort(bygg({ bilvideor: { ...LISTA, videor: [{ ...LISTA.videor[0], text: "5D-bio" }] } }));
  if (!med.startsWith("ev-vid-bred") || !med.includes('ev-vid-text">5D-bio<')) throw new Error("textraden saknas");
  for (const text of [undefined, null]) {
    const [utan] = kort(bygg({ bilvideor: { ...LISTA, videor: [{ ...LISTA.videor[0], text }] } }));
    if (utan.includes("ev-vid-text") || utan.startsWith("ev-vid-bred")) throw new Error("tom textrad ritades");
  }
});

prov("dagens klipp står som i dag, gårdagens som i går", () => {
  const dag = n => { const d = new Date(); d.setDate(d.getDate() - n);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const k = kort(bygg({ bilvideor: { ...LISTA, videor: [0, 1, 3].map(n => ({ ...LISTA.videor[0], datum: dag(n) })) } }));
  ["· i dag<", "· i går<", "· 3 dagar sedan<"].forEach((t, i) => { if (!k[i].includes(t)) throw new Error("saknar " + t); });
});

console.log(fel ? "\n" + fel + " prov FALLERADE\n" : "\nAlla prov gick igenom\n");
process.exit(fel ? 1 : 0);
