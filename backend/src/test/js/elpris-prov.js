/* Elbilsladdning — (c) 2026 Robert Andersson Kopler. Alla rattigheter forbehallna. */
/*
 * Prov för elprisremsan och chattens elpriskontext i ev-app.js.
 *
 * Kör:  node backend/src/test/js/elpris-prov.js
 *
 * VARFÖR DEN FINNS. 2026-12-13 visade remsan "Ingen snabbladdare hittad" i Kungsbacka medan
 * kartan visade laddare: kalkylatorn hade ingen station (stationskällan svarar ibland tomt),
 * och remsan hade ingen annan väg. Nu frågar den /api/charging-price som reserv. Samma dag
 * bestämdes att ALLA priser visas inkl. moms, och chatten fick elprisläget som kontext.
 *
 * HUR DEN LÄSER KODEN. Blocket från "ELPRISREMSAN" till window.evSattEgetElpris klipps ut ur
 * den riktiga ev-app.js tillsammans med prislogiken och esc(), och körs mot en låtsad DOM.
 */
const fs = require("fs");
const path = require("path");

const APP = path.join(__dirname, "..", "..", "main", "resources", "static", "ev-app.js");
const kalla = fs.readFileSync(APP, "utf8");
const pris = kalla.slice(kalla.indexOf("// ===== PRISLOGIK BÖRJAR"), kalla.indexOf("// ===== PRISLOGIK SLUTAR"));
const i = kalla.indexOf("  // ===== ELPRISREMSAN");
const j = kalla.indexOf("  };", kalla.indexOf("window.evSattEgetElpris")) + 4;
const escI = kalla.indexOf("  function esc(s) {");
if (i < 0 || j < 4 || escI < 0) { console.error("Hittade inte remsans block i ev-app.js"); process.exit(1); }
const escBlock = kalla.slice(escI, kalla.indexOf("\n  }\n", escI) + 4);

let fel = 0, ok = 0;
function prov(namn, villkor, detalj) {
  if (villkor) { ok++; console.log("  ok   " + namn); }
  else { fel++; console.log("  FEL  " + namn + (detalj ? "\n       " + detalj : "")); }
}

function bygg(state, laddprisSvar) {
  const el = { innerHTML: "" };
  const anrop = [];
  global.window = {};
  global.document = { getElementById: id => id === "ev-elpris-remsa" ? el : null, activeElement: null };
  global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  global.fetch = u => {
    anrop.push(u);
    if (u.includes("/api/charging-price")) return Promise.resolve({ ok: true, json: () => Promise.resolve(laddprisSvar) });
    return new Promise(() => {});
  };
  const [remsa, kontext] = new Function("state", "BILRESA_API", "API",
    pris + escBlock + kalla.slice(i, j) + "\n return [evElprisRemsa, elprisKontext];")(state, "https://bilresa", "https://api");
  const text = () => el.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return { remsa, kontext, text, anrop };
}

function basState(calc) {
  return {
    lat: 57.4875, lon: 12.0761, city: "Kungsbacka",
    elzoner: [{ zone: "SE3", spot: 2.0 }, { zone: "SE1", spot: 1.0 }],
    elprisZon: { SE3: { zone: "SE3", spot: 2.0, _source: "elprisetjustnu", updated: "2026-12-13T20:00:00+01:00",
      cheapest: { start: "2026-12-14T04:00:00+01:00", spot: 1.2 } } },
    elprisHamtar: {}, elkostnad: { skattKr: 0.36, elnatKr: 0.28, kontrollerad: "2026-12-13" },
    laddpriser: { avgNationalKr: 4.88, cheapest: { operator: "Bee", priceKr: 3.29 }, priciest: { operator: "Easypark", priceKr: 6.9 } },
    lastData: { stations: [] }, lastCalc: calc
  };
}

const EON = { source: "nearest-station", priceKr: 4.75, station: "Kungsbacka Storgatan - E.ON", distanceKm: 0.3, maxKw: 50 };

(async () => {
  console.log("Moms");
  {
    const r = bygg(basState({ kwhCharge: 40, stationName: "X", stationKm: 1, stationKw: 50, krPerKwh: 5 }), EON);
    r.remsa();
    prov("spotpriset visas inkl. moms (2,00 x 1,25 = 2,50)", r.text().includes("Spotpris SE3 2,50"), r.text().slice(0, 200));
    prov("spotrutan säger inkl. moms", r.text().includes("Inkl. moms, före skatt och nätavgift"));
    prov("lägsta zonen inkl. moms (SE1 1,25)", r.text().includes("SE1 1,25"));
    prov("källraden säger att alla priser är inkl. moms", r.text().includes("Alla priser inkl. moms"));
    prov("hemmapris (2,00+0,36+0,28) x 1,25 = 3,30", r.text().includes("3,30"));
  }

  console.log("Reserv för närmaste laddare");
  {
    const r = bygg(basState({ kwhCharge: 45.6, stationName: null, krPerKwh: null }), EON);
    r.remsa();
    prov("utan station söker remsan i stället för att säga 'ingen'", r.text().includes("Söker närmaste snabbladdare"));
    await new Promise(res => setTimeout(res, 20));
    prov("reserven visar E.ON Storgatan med pris", /4,75 kr\/kWh Kungsbacka Storgatan - E\.ON · 0,3 km · 50 kW/.test(r.text()), r.text());
    prov("jämförelsen räknar med reservpriset", r.text().includes("Publik 217 kr"));
    r.remsa(); r.remsa();
    prov("en position ger ett enda anrop", r.anrop.filter(u => u.includes("charging-price")).length === 1);
    prov("anropet bär positionen", r.anrop.some(u => u.includes("/api/charging-price?lat=57.4875&lon=12.0761")));
  }
  {
    const st = basState({ kwhCharge: 45.6, stationName: null });
    st.lastData = { stations: [], sourceError: "OCM nere" };
    const r = bygg(st, { source: "national-average", avgNationalKr: 4.88 });
    r.remsa();
    await new Promise(res => setTimeout(res, 20));
    prov("källfel ger ett ärligt besked", r.text().includes("Laddstationsdatan svarar inte just nu"), r.text());
  }
  {
    const r = bygg(basState({ kwhCharge: 45.6, stationName: "Kalkylens station", stationKm: 2, stationKw: 150, krPerKwh: 4 }), EON);
    r.remsa();
    prov("finns kalkylens station frågas ingen reserv", r.anrop.filter(u => u.includes("charging-price")).length === 0);
    prov("kalkylens station visas", r.text().includes("Kalkylens station"));
  }

  console.log("Chattens elpriskontext");
  {
    const r = bygg(basState({ kwhCharge: 40, stationName: "E.ON", stationKm: 0.3, stationKw: 50, krPerKwh: 4.75 }), EON);
    const k = r.kontext() || "";
    prov("rubriken säger inkl. moms", k.includes("ELPRIS JUST NU (alla priser inkl. moms"), k);
    prov("zonen och orten", k.includes("Elzon: SE3 (uppskattad från positionen, Kungsbacka)"));
    prov("spot inkl. moms och övriga zoner", k.includes("Spotpris SE3 just nu: 2,50") && k.includes("SE1 1,25"));
    prov("hemmapriset", k.includes("Uppskattat hemmapris just nu: ~3,30"));
    prov("billigaste tiden", k.includes("Billigast kommande: i natt kl 04:00"));
    prov("närmaste publika", k.includes("Närmaste publika snabbladdare: E.ON, 0,3 km, 50 kW, 4,75"));
    prov("riksnittet och operatörerna", k.includes("riksnitt 4,88, billigast Bee 3,29, dyrast Easypark 6,90"));
    prov("kalkylens laddning hemma mot publikt", k.includes("hemma ~132 kr, vid närmaste publika ~190 kr"), k);
  }
  {
    const st = basState({});
    st.elzoner = []; st.elprisZon = {};
    const r = bygg(st, EON);
    prov("utan elpris ingen kontext (chatten ska inte gissa)", r.kontext() === null);
  }

  console.log(`\n${ok} ok, ${fel} fel`);
  process.exit(fel ? 1 : 0);
})();
