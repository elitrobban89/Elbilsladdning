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

const klipp = namn => { const n = kalla.indexOf("  function " + namn + "("); return "\n" + kalla.slice(n, kalla.indexOf("\n  }\n", n) + 4); };

let fel = 0, ok = 0;
function prov(namn, villkor, detalj) {
  if (villkor) { ok++; console.log("  ok   " + namn); }
  else { fel++; console.log("  FEL  " + namn + (detalj ? "\n       " + detalj : "")); }
}

function bygg(state, laddprisSvar, lager = {}) {
  const el = { innerHTML: "" };
  const anrop = [];
  global.window = {};
  global.matchMedia = () => ({ matches: false });
  global.document = { getElementById: id => id === "ev-elpris-remsa" ? el : null, activeElement: null };
  global.localStorage = { getItem: k => (k in lager ? lager[k] : null), setItem: (k, v) => { lager[k] = String(v); }, removeItem: k => { delete lager[k]; } };
  global.fetch = u => {
    anrop.push(u);
    if (u.includes("/api/charging-price")) {
      if (laddprisSvar && laddprisSvar.status) return Promise.resolve({ ok: false, status: laddprisSvar.status, json: () => Promise.resolve({}) });
      return Promise.resolve({ ok: true, json: () => Promise.resolve(laddprisSvar) });
    }
    return new Promise(() => {});
  };
  const [remsa, kontext] = new Function("state", "BILRESA_API", "API",
    pris + escBlock + ["evFyll", "evElprisKort", "evTipsrutor", "evTipsScen", "evBilSvg", "evPelare"].map(klipp).join("") + "\n function evBil() { return state.bil || null; }" + kalla.slice(i, j) + "\n return [evElprisRemsa, elprisKontext];")(state, "https://bilresa", "https://api");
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
    prov("ruta 1 visar elpriset allt inräknat, (2,00+0,36+0,28) x 1,25 = 3,30", r.text().includes("Elpris SE3, allt inräknat ~3,30"), r.text().slice(0, 300));
    prov("ruta 1 delar upp priset, allt inkl. moms", r.text().includes("spot 2,50 · skatt 0,45 · nät 0,35"));
    prov("lägsta zonen allt inräknat (SE1 ~2,05)", r.text().includes("SE1 ~2,05"));
    prov("ruta 2 visar billigaste tiden allt inräknat", r.text().includes("Ladda hemma 🌙 i natt kl 04:00 ~2,30"), r.text().slice(0, 400));
    prov("ruta 2 räknar laddningen till billigaste priset (40 kWh x 2,30)", r.text().includes("laddningen ~92 kr"));
    prov("källraden säger att alla priser är inkl. moms", r.text().includes("Alla priser inkl. moms"));
    const kort = new Function(pris + klipp("evElprisKort") + "\n return evElprisKort;")(), c40 = { batteryKwh: 66, rangeKm: 487 };
    const L = { hemma: 3.3, eget: null, zon: "SE3", skattKr: 0.36, elnatKr: 0.28, billigast: { nar: "i natt", kl: "04:00", kr: 2.3 }, st: { kr: 5 } };
    const tal = (...a) => JSON.stringify(kort(...a).map(k => k.stapel[1].map(r => r[0] + " " + r[1])));
    const zoner = [{ zone: "SE3", spot: 2 }, { zone: "SE1", spot: 1 }];
    prov("bilens kort: batteriet, milen och elzonerna", tal(c40, L, zoner) === '[["Hemma nu 218","Hemma i natt kl 04:00 152","Närmaste laddare 330"],["Hemma 5.3","Närmaste laddare 8"],["SE1 135","SE3 218"]]', tal(c40, L, zoner));
    prov("utan laddare i närheten används riksnittet", tal(c40, { ...L, st: null }, null, 4.88).includes("Snabbladdare, snitt 322"), tal(c40, { ...L, st: null }, null, 4.88));
    prov("eget elpris: varken billigaste tiden eller andra elzoner", tal(c40, { ...L, eget: 2, hemma: 2 }, zoner) === '[["Hemma, ditt pris 132","Närmaste laddare 330"],["Hemma 3.2","Närmaste laddare 8"]]', tal(c40, { ...L, eget: 2, hemma: 2 }, zoner));
    prov("utan elpris inga kort", kort(c40, { ...L, hemma: null }, zoner).length === 0);
  }

  console.log("Reserv för närmaste laddare");
  {
    const r = bygg({ ...basState({ kwhCharge: 45.6, stationName: null, krPerKwh: null }), bil: { name: "C40", batteryKwh: 66, rangeKm: 487 } }, EON);
    r.remsa();
    prov("utan station söker remsan i stället för att säga 'ingen'", r.text().includes("Söker närmaste laddare"));
    await new Promise(res => setTimeout(res, 20));
    prov("reserven visar E.ON Storgatan med pris", /4,75 kr\/kWh Kungsbacka Storgatan - E\.ON · 0,3 km · 50 kW/.test(r.text()), r.text());
    prov("bilens kort räknar med reservpriset, 66 kWh x 4,75", r.text().includes("Närmaste laddare 314 kr"), r.text());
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

  console.log("Fler reserver (2026-12-13: \"Ingen snabbladdare inom 15 km\" i Kungsbacka)");
  {
    const st = basState({ kwhCharge: 30, stationName: null });
    st.lastData = { stations: [
      { name: "Långt bort AC", distanceKm: 2.0, maxEffKw: 22, connectorType: "Type 2 (AC)", chargepricePerKwh: "3,50 kr/kWh" },
      { name: "Hamntorget AC", distanceKm: 0.2, maxEffKw: 11, connectorType: "Type 2 (AC)", chargepricePerKwh: "~3,90 kr/kWh" } ] };
    const r = bygg(st, EON);
    r.remsa();
    prov("utan snabbladdare visas närmaste laddare med pris ur listan, även AC", /3,90 kr\/kWh Hamntorget AC · 0,2 km · 11 kW/.test(r.text()), r.text());
    prov("då frågas ingen reserv", r.anrop.filter(u => u.includes("charging-price")).length === 0);
  }
  {
    const r = bygg(basState({ kwhCharge: 30, stationName: null }), { status: 429 });
    r.remsa();
    await new Promise(res => setTimeout(res, 20));
    prov("429 från reserven ger inte \"ingen laddare\"", r.text().includes("Kunde inte hämta laddare just nu"), r.text());
    prov("felet sparas inte som ett tomt svar", !r.text().includes("Ingen publik laddare"));
  }
  {
    const lager = {};
    const r1 = bygg(basState({ kwhCharge: 30, stationName: "Kungsbacka Storgatan - E.ON", stationKm: 0.3, stationKw: 50, krPerKwh: 4.75 }), EON, lager);
    r1.remsa();
    prov("visad laddare sparas i webbläsaren", (lager["ev-kand-laddare"] || "").includes("Storgatan"));
    const st2 = basState({ kwhCharge: 30, stationName: null });
    st2.lat = 57.49; // ca 300 m bort
    const r2 = bygg(st2, { source: "national-average" }, lager);
    r2.remsa();
    await new Promise(res => setTimeout(res, 20));
    prov("senast kända laddare visas när alla källor är tomma", r2.text().includes("Kungsbacka Storgatan - E.ON · 0,3 km · 50 kW · senast kända"), r2.text());
    const st3 = basState({ kwhCharge: 30, stationName: null });
    st3.lat = 57.70; // Göteborg, över 3 mil bort
    const r3 = bygg(st3, { source: "national-average" }, lager);
    r3.remsa();
    await new Promise(res => setTimeout(res, 20));
    prov("men inte på en annan ort", !r3.text().includes("senast kända") && r3.text().includes("Ingen publik laddare med pris"), r3.text());
  }

  console.log("Chattens elpriskontext");
  {
    const r = bygg(basState({ kwhCharge: 40, stationName: "E.ON", stationKm: 0.3, stationKw: 50, krPerKwh: 4.75 }), EON);
    const k = r.kontext() || "";
    prov("rubriken säger inkl. moms", k.includes("ELPRIS JUST NU (alla priser inkl. moms"), k);
    prov("zonen och orten", k.includes("Elzon: SE3 (uppskattad från positionen, Kungsbacka)"));
    prov("spot inkl. moms och övriga zoner", k.includes("Spotpris SE3 just nu: 2,50") && k.includes("SE1 1,25"));
    prov("elpriset allt inräknat", k.includes("Elpris allt inräknat just nu (det man betalar per kWh hemma): ~3,30"));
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
